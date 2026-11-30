import { isValidApprovedValidity, isWithinApprovedValidity, needsOperationalVerification } from './permitLifecycle.js';
import { runLifecycleScheduler } from './permitLifecycleService.js';
import {
  getShiftWindow,
  isSameOperationalShift,
  isShiftEnabled,
  isWithinShift,
  nextShiftWindow,
  resolveOperationalShift,
  shiftDateString,
} from './operationalShift.js';

export class OperationalError extends Error {
  constructor(message, status = 409) {
    super(message);
    this.name = 'OperationalError';
    this.status = status;
  }
}

async function getConfiguration(client) {
  return client.operationalConfiguration.upsert({
    where: { id: 1 },
    update: {},
    create: { id: 1 },
  });
}

export async function setOperationalConfiguration(client, {
  actorId,
  dayShiftEnabled,
  nightShiftEnabled,
  reminderLeadMinutes,
  policyReference,
}) {
  if (typeof dayShiftEnabled !== 'boolean' || typeof nightShiftEnabled !== 'boolean') {
    throw new OperationalError('Shift enablement values must be boolean', 400);
  }
  if (!Number.isInteger(reminderLeadMinutes) || reminderLeadMinutes < 0 || reminderLeadMinutes > 180) {
    throw new OperationalError('Reminder lead time must be between 0 and 180 minutes', 400);
  }
  const reference = typeof policyReference === 'string' ? policyReference.trim() : '';
  return client.$transaction(async (tx) => {
    await getConfiguration(tx);
    await tx.$queryRaw`SELECT id FROM operational_configuration WHERE id = 1 FOR UPDATE`;
    const current = await tx.operationalConfiguration.findUnique({ where: { id: 1 } });
    const previous = {
      dayShiftEnabled: current.dayShiftEnabled,
      nightShiftEnabled: current.nightShiftEnabled,
      reminderLeadMinutes: current.reminderLeadMinutes,
      policyReference: current.policyReference,
    };
    const updated = {
      dayShiftEnabled, nightShiftEnabled, reminderLeadMinutes,
      policyReference: reference || current.policyReference,
    };
    const configuration = await tx.operationalConfiguration.update({
      where: { id: 1 },
      data: { ...updated, updatedBy: actorId },
    });
    await tx.operationalConfigurationAudit.create({ data: { actorId, previous, updated, changedAt: configuration.updatedAt } });
    return configuration;
  });
}

async function recordHistory(tx, entry) {
  return tx.permitStatusHistory.create({ data: entry });
}

async function createNotification(tx, entry) {
  const dedupeKey = `${entry.dedupeKey}:user:${entry.userId}`;
  return tx.notification.upsert({
    where: { dedupeKey },
    update: {},
    create: { ...entry, dedupeKey },
  });
}

async function responsiblePtwcIds(client, permit) {
  const ids = [...new Set([permit.userId, permit.ptwcAssignedBy].filter(Boolean))];
  if (ids.length === 0) return [];
  const users = await client.user.findMany({
    where: { id: { in: ids }, role: 'PTWC' },
    select: { id: true },
  });
  return users.map((user) => user.id);
}

async function lockPermit(tx, permitId) {
  return tx.$queryRaw`SELECT id, status, lifecycle_status AS "lifecycleStatus" FROM permit_planning WHERE id = ${permitId} FOR UPDATE`;
}

async function lockedPermitFor(tx, permitId, statuses) {
  const [locked] = await lockPermit(tx, permitId);
  if (!locked || (statuses && !statuses.includes(locked.lifecycleStatus))) return null;
  return tx.permitPlanning.findUnique({
    where: { id: permitId },
    include: { user: { select: { id: true, role: true } } },
  });
}

function assertPtwcScope(actor, permit) {
  const actorRole = actor?.role ?? actor?.user?.role;
  if (actorRole !== 'PTWC') throw new OperationalError('PTWC confirmation is required', 403);
  if (permit.userId !== actor.id && permit.ptwcAssignedBy !== actor.id) {
    throw new OperationalError('You are not allowed to operate this permit', 403);
  }
}

function appendVerificationReason(current, reason) {
  const reasons = new Set((current || '').split(',').map((value) => value.trim()).filter(Boolean));
  reasons.add(reason);
  return [...reasons].join(', ');
}

function readApprovedTimestamp(value) {
  if (value == null || value === '') return null;
  const match = typeof value === 'string' && /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d{3})?)?(?:Z|[+-]\d{2}:\d{2})$/.exec(value);
  const calendarDate = match && new Date(`${match[1]}T00:00:00Z`);
  if (!match || !Number.isFinite(Date.parse(value)) || !Number.isFinite(calendarDate.getTime())
      || calendarDate.toISOString().slice(0, 10) !== match[1]) {
    throw new OperationalError('Approved validity requires an ISO timestamp with a timezone', 400);
  }
  return new Date(value);
}

export async function verifyLegacyPermit(client, {
  permitId, actor, workShift, approvedValidityStart, approvedValidityEnd, progressPercentage,
  documentReference, neverOpened, remarks, historicalEvidence, at = new Date(),
}) {
  if (!['ADMIN', 'PTWC'].includes(actor?.role)) throw new OperationalError('Admin or responsible PTWC authorization is required', 403);
  if (typeof remarks !== 'string' || !remarks.trim()) throw new OperationalError('Verification remarks are required', 400);
  if (workShift != null && !['DAY', 'NIGHT'].includes(workShift)) throw new OperationalError('Invalid work shift', 400);
  if (typeof documentReference !== 'string' || !documentReference.trim()) {
    throw new OperationalError('A reference to the reviewed permit records is required', 400);
  }
  if (progressPercentage != null && (!Number.isInteger(progressPercentage) || progressPercentage < 0 || progressPercentage > 100)) {
    throw new OperationalError('Verified progress must be an integer between 0 and 100', 400);
  }
  const submittedStart = readApprovedTimestamp(approvedValidityStart);
  const submittedEnd = readApprovedTimestamp(approvedValidityEnd);

  return client.$transaction(async (tx) => {
    const permit = await lockedPermitFor(tx, permitId);
    if (!permit) throw new OperationalError('Permit not found', 404);
    if (actor.role === 'PTWC') assertPtwcScope(actor, permit);
    if (!needsOperationalVerification(permit)) {
      throw new OperationalError('Permit is not eligible for administrative verification');
    }

    const configuration = await getConfiguration(tx);
    const shift = permit.workShift ?? workShift;
    if (permit.workShift && workShift && workShift !== permit.workShift) {
      throw new OperationalError('Changes to an assigned shift require the approved amendment process');
    }
    const hasApprovals = Boolean(permit.aaApprovedAt && permit.aaApprovedBy && permit.scApprovedAt && permit.scApprovedBy);
    if ((submittedStart && permit.approvedValidityStart && submittedStart.getTime() !== permit.approvedValidityStart.getTime())
        || (submittedEnd && permit.approvedValidityEnd && submittedEnd.getTime() !== permit.approvedValidityEnd.getTime())) {
      throw new OperationalError('Changes to approved validity require the approved amendment process');
    }
    if (progressPercentage != null && permit.progressPercentage != null && permit.progressPercentage !== progressPercentage) {
      throw new OperationalError('Existing cumulative progress requires the authorized correction process');
    }
    const recovered = {};
    if (hasApprovals && isShiftEnabled(configuration, shift) && !permit.workShift) recovered.workShift = shift;
    const proposedValidity = {
      approvedValidityStart: permit.approvedValidityStart ?? submittedStart,
      approvedValidityEnd: permit.approvedValidityEnd ?? submittedEnd,
    };
    if (submittedStart || submittedEnd) {
      if (!hasApprovals) throw new OperationalError('Existing AA and SC approvals are required to restore approved validity');
      if (!isValidApprovedValidity(proposedValidity)) throw new OperationalError('A complete and valid approved validity range is required', 400);
      if (!permit.approvedValidityStart) recovered.approvedValidityStart = submittedStart;
      if (!permit.approvedValidityEnd) recovered.approvedValidityEnd = submittedEnd;
    }
    if (permit.progressPercentage == null && progressPercentage != null) recovered.progressPercentage = progressPercentage;

    const reviewed = { ...permit, ...recovered };
    const evidence = typeof historicalEvidence === 'string' ? historicalEvidence.trim() : '';
    const blockers = [];
    if (!isShiftEnabled(configuration, reviewed.workShift)) blockers.push('SHIFT_MISSING_OR_DISABLED');
    if (!isValidApprovedValidity(reviewed) || at >= reviewed.approvedValidityEnd
        || (permit.lifecycleStatus === 'ACTIVE' && !isWithinApprovedValidity(reviewed, at))) {
      blockers.push('APPROVED_VALIDITY_REQUIRES_REVIEW');
    }
    if (!hasApprovals) blockers.push('APPROVAL_RECORDS_REQUIRE_REVIEW');
    if (reviewed.progressPercentage == null) blockers.push('CUMULATIVE_PROGRESS_NOT_VERIFIED');
    const neverOpenedVerified = neverOpened === true && reviewed.progressPercentage === 0
      && [null, 'NEW_PERMIT'].includes(permit.workProgressStatus)
      && [null, 'New Permit'].includes(permit.workProgress)
      && !permit.currentOperationalShiftId && !permit.currentOperationalSessionId
      && [null, 'NOT_OPENED', 'NOT_APPLICABLE', 'AWAITING_OPENING'].includes(permit.shiftOperationalStatus)
      && !await tx.operationalShift.count({ where: { permitId } })
      && !await tx.progressUpdate.count({ where: { permitId } });
    let verifiedSessionId = null;
    if (neverOpened !== true && evidence && permit.lifecycleStatus === 'ACTIVE'
        && ['TEMPORARILY_CLOSED', 'AWAITING_REISSUANCE'].includes(permit.shiftOperationalStatus)
        && reviewed.workShift && permit.currentOperationalShiftId && !permit.currentOperationalSessionId
        && reviewed.progressPercentage != null && reviewed.progressPercentage < 100) {
      const shift = await tx.operationalShift.findFirst({
        where: { id: permit.currentOperationalShiftId, permitId, shiftType: reviewed.workShift,
          status: { in: ['TEMPORARILY_CLOSED', 'AWAITING_REISSUANCE', 'CLOSED'] }, openedAt: { not: null }, closedAt: { not: null } },
      });
      const session = shift && await tx.operationalSession.findFirst({
        where: { operationalShiftId: shift.id },
        orderBy: { segmentNumber: 'desc' },
      });
      if (session?.closedAt && session.closingProgress === reviewed.progressPercentage
          && !await tx.operationalSession.count({ where: { shift: { permitId }, closedAt: null } })) {
        verifiedSessionId = session.id;
      }
    }
    if (!neverOpenedVerified && !verifiedSessionId) {
      blockers.push('HISTORICAL_OPERATIONS_REQUIRE_REVIEW');
    }

    const cleared = blockers.length === 0;
    const nextStatus = cleared && neverOpenedVerified && permit.lifecycleStatus === 'ACTIVE'
      ? 'AWAITING_OPENING' : permit.shiftOperationalStatus;
    const updated = await tx.permitPlanning.update({
      where: { id: permit.id },
      data: {
        ...recovered,
        lifecycleVerificationRequired: !cleared,
        lifecycleVerificationReason: cleared ? null : blockers.join(', '),
        ...(cleared ? {
          shiftOperationalStatus: nextStatus,
          workProgressStatus: verifiedSessionId ? 'IN_PROGRESS' : 'NEW_PERMIT',
          workProgress: verifiedSessionId ? 'In Progress' : 'New Permit',
        } : {}),
      },
    });
    await recordHistory(tx, {
      permitId,
      category: 'SHIFT_OPERATIONAL',
      fromStatus: permit.shiftOperationalStatus,
      toStatus: nextStatus ?? 'NOT_OPENED',
      action: cleared ? 'LEGACY_VERIFICATION_CLEARED' : 'LEGACY_VERIFICATION_REVIEWED',
      reason: remarks.trim(),
      previousProgress: permit.progressPercentage,
      newProgress: updated.progressPercentage,
      details: JSON.stringify({
        actorRole: actor.role,
        documentReference: documentReference.trim(),
        historicalEvidence: evidence || null,
        verifiedSessionId,
        neverOpened: neverOpened === true,
        before: {
          workShift: permit.workShift,
          approvedValidityStart: permit.approvedValidityStart,
          approvedValidityEnd: permit.approvedValidityEnd,
          progressPercentage: permit.progressPercentage,
          workProgress: permit.workProgress,
          workProgressStatus: permit.workProgressStatus,
          verificationReason: permit.lifecycleVerificationReason,
        },
        recovered,
        verified: {
          workShift: updated.workShift,
          approvedValidityStart: updated.approvedValidityStart,
          approvedValidityEnd: updated.approvedValidityEnd,
          progressPercentage: updated.progressPercentage,
          shiftOperationalStatus: updated.shiftOperationalStatus,
        },
        blockers,
      }),
      source: 'USER',
      actorId: actor.id,
      effectiveAt: at,
    });
    return { permit: updated, cleared, blockers };
  });
}

async function reconcileActivatedPermits(client, { at, limit }) {
  const result = { scanned: 0, awaitingOpening: 0, notApplicable: 0, skipped: 0 };
  const configuration = await getConfiguration(client);
  let cursor;

  while (true) {
    const permits = await client.permitPlanning.findMany({
      where: {
        lifecycleStatus: 'ACTIVE',
        OR: [
          { shiftOperationalStatus: { in: ['NOT_OPENED', 'NOT_APPLICABLE'] } },
          { shiftOperationalStatus: null },
        ],
      },
      orderBy: { id: 'asc' },
      take: limit,
      include: { user: { select: { id: true, role: true } } },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (permits.length === 0) break;
    result.scanned += permits.length;
    cursor = permits.at(-1).id;

    for (const permit of permits) {
      for (const userId of await responsiblePtwcIds(client, permit)) {
        await createNotification(client, {
          userId,
          permitId: permit.id,
          type: 'PERMIT_ACTIVATED',
          title: 'Permit activated',
          message: `Permit ${permit.permitNumber || permit.id} is now Active within its approved validity period.`,
          dedupeKey: `permit:${permit.id}:activated`,
        });
      }
      if (!permit.workShift || !isShiftEnabled(configuration, permit.workShift)) {
        const updated = await client.permitPlanning.updateMany({
          where: { id: permit.id, lifecycleStatus: 'ACTIVE', shiftOperationalStatus: permit.shiftOperationalStatus, workShift: permit.workShift },
          data: {
            shiftOperationalStatus: 'NOT_APPLICABLE',
            ...(permit.workShift ? {} : {
              lifecycleVerificationRequired: true,
              lifecycleVerificationReason: appendVerificationReason(permit.lifecycleVerificationReason, 'MISSING_WORK_SHIFT'),
            }),
          },
        });
        if (updated.count === 1) result.notApplicable += 1;
        else result.skipped += 1;
        continue;
      }

      const updated = await client.permitPlanning.updateMany({
        where: { id: permit.id, lifecycleStatus: 'ACTIVE', shiftOperationalStatus: permit.shiftOperationalStatus, lifecycleVerificationRequired: false },
        data: { shiftOperationalStatus: 'AWAITING_OPENING' },
      });
      if (updated.count !== 1) {
        result.skipped += 1;
        continue;
      }
      result.awaitingOpening += 1;
      await recordHistory(client, {
        permitId: permit.id,
        category: 'SHIFT_OPERATIONAL',
        fromStatus: permit.shiftOperationalStatus,
        toStatus: 'AWAITING_OPENING',
        action: 'PERMIT_ACTIVATED',
        reason: 'Permit active within approved validity; PTWC opening confirmation required',
        source: 'SYSTEM',
        effectiveAt: at,
      });
      for (const userId of await responsiblePtwcIds(client, permit)) {
        await createNotification(client, {
          userId,
          permitId: permit.id,
          type: 'INITIAL_OPENING_REQUIRED',
          title: 'Initial permit opening required',
          message: `Permit ${permit.permitNumber || permit.id} is Active and awaiting PTWC opening confirmation.`,
          dedupeKey: `permit:${permit.id}:initial-opening`,
        });
      }
    }

    if (permits.length < limit || result.skipped > 0) break;
  }
  return result;
}

async function ensureShiftRecord(tx, permit, window, at) {
  const existing = await tx.operationalShift.findUnique({
    where: {
      permitId_shiftDate_shiftType: {
        permitId: permit.id,
        shiftDate: window.operationalShiftDate,
        shiftType: window.shiftType,
      },
    },
  });
  if (existing) return existing;
  return tx.operationalShift.create({
    data: {
      permitId: permit.id,
      shiftDate: window.operationalShiftDate,
      shiftType: window.shiftType,
      scheduledStart: window.scheduledStart,
      scheduledEnd: window.scheduledEnd,
      status: 'AWAITING_OPENING',
      remarks: 'Operational shift record created on first eligible opening.',
    },
  });
}

async function ensureCompliance(tx, permit, shift, configuration) {
  const dueAt = new Date(Math.min(shift.scheduledEnd.getTime(), permit.approvedValidityEnd.getTime()));
  const lead = configuration.reminderLeadMinutes * 60 * 1000;
  const reminderAt = new Date(Math.max(
    shift.scheduledStart.getTime(),
    Math.min(shift.scheduledEnd.getTime() - lead, dueAt.getTime() - 60 * 1000)
  ));
  return tx.progressCompliance.upsert({
    where: { operationalShiftId: shift.id },
    update: {},
    create: {
      permitId: permit.id,
      operationalShiftId: shift.id,
      reminderAt,
      dueAt,
      status: 'PENDING',
    },
  });
}

export async function openPermit(client, {
  permitId,
  actor,
  at = new Date(),
  formalPtwRequirementsConfirmed = false,
  remarks = '',
  expectedStatus: requestedStatus,
}) {
  const configuration = await getConfiguration(client);
  return client.$transaction(async (tx) => {
    const permit = await lockedPermitFor(tx, permitId);
    if (!permit) throw new OperationalError('Permit not found', 404);
    assertPtwcScope(actor, permit);
    if (permit.lifecycleStatus !== 'ACTIVE') throw new OperationalError('Permit is not Active');
    if (needsOperationalVerification(permit)) throw new OperationalError('Administrative verification is required');
    if (requestedStatus !== undefined && requestedStatus !== permit.shiftOperationalStatus) {
      throw new OperationalError('Permit status changed. Refresh the permit before opening.');
    }
    if (permit.progressPercentage === 100 || permit.workProgressStatus === 'COMPLETED') {
      throw new OperationalError('Permit has already reached 100% progress');
    }
    if (!isWithinApprovedValidity(permit, at)) throw new OperationalError('Permit is outside approved validity');
    if (!permit.workShift || !isShiftEnabled(configuration, permit.workShift)) {
      throw new OperationalError('Assigned work shift is not enabled', 409);
    }
    const window = resolveOperationalShift(at);
    if (window.shiftType !== permit.workShift || !isWithinShift(window, at)) {
      throw new OperationalError('Opening is only allowed during the assigned operational shift', 409);
    }
    if (formalPtwRequirementsConfirmed !== true) {
      throw new OperationalError('Applicable formal PTW opening requirements must be confirmed', 400);
    }
    if (permit.shiftOperationalStatus === 'OPEN' || permit.currentOperationalSessionId) {
      throw new OperationalError('An open operational session already exists', 409);
    }

    let action = 'INITIAL_OPENING';
    let expectedStatus = permit.shiftOperationalStatus;
    if (expectedStatus === 'TEMPORARILY_CLOSED') {
      const currentShift = permit.currentOperationalShiftId
        ? await tx.operationalShift.findUnique({ where: { id: permit.currentOperationalShiftId } })
        : null;
      if (!currentShift) throw new OperationalError('Previous operational shift record is missing', 409);
      if (isSameOperationalShift(currentShift, window)) {
        action = 'SAME_SHIFT_REOPENING';
      } else {
        if (requestedStatus) throw new OperationalError('The same shift has ended. Refresh for re-issuance.');
        const changed = await tx.permitPlanning.updateMany({
          where: { id: permit.id, shiftOperationalStatus: 'TEMPORARILY_CLOSED' },
          data: { shiftOperationalStatus: 'AWAITING_REISSUANCE' },
        });
        if (changed.count !== 1) throw new OperationalError('Permit changed before re-issuance');
        await recordHistory(tx, {
          permitId: permit.id,
          category: 'SHIFT_OPERATIONAL',
          fromStatus: 'TEMPORARILY_CLOSED',
          toStatus: 'AWAITING_REISSUANCE',
          action: 'NEXT_SHIFT_STARTED',
          reason: 'Next assigned operational shift started; PTWC re-issuance confirmation required',
          source: 'SYSTEM',
          effectiveAt: at,
        });
        expectedStatus = 'AWAITING_REISSUANCE';
        action = 'REISSUANCE';
      }
    } else if (expectedStatus === 'AWAITING_REISSUANCE') {
      action = 'REISSUANCE';
    } else if (expectedStatus !== 'AWAITING_OPENING') {
      throw new OperationalError('Permit is not eligible for opening or re-issuance');
    }

    const shift = await ensureShiftRecord(tx, permit, window, at);
    if (shift.status === 'CLOSED') throw new OperationalError('Operational shift is closed');
    const lastSegment = await tx.operationalSession.findFirst({
      where: { operationalShiftId: shift.id },
      orderBy: { segmentNumber: 'desc' },
    });
    const session = await tx.operationalSession.create({
      data: {
        operationalShiftId: shift.id,
        segmentNumber: (lastSegment?.segmentNumber || 0) + 1,
        openedAt: at,
        openedBy: actor.id,
        openingProgress: permit.progressPercentage ?? 0,
        remarks: remarks.trim() || null,
      },
    });
    await ensureCompliance(tx, permit, shift, configuration);
    await tx.operationalShift.updateMany({
      where: { id: shift.id, status: { not: 'CLOSED' } },
      data: {
        status: 'OPEN',
        openedAt: shift.openedAt || at,
        openedBy: shift.openedBy || actor.id,
        lastReissuedAt: action === 'REISSUANCE' ? at : shift.lastReissuedAt,
        openingProgress: shift.openingProgress ?? permit.progressPercentage ?? 0,
      },
    });

    const updated = await tx.permitPlanning.updateMany({
      where: {
        id: permit.id,
        lifecycleStatus: 'ACTIVE',
        shiftOperationalStatus: expectedStatus,
        currentOperationalSessionId: null,
        approvedValidityEnd: { gt: at },
      },
      data: {
        shiftOperationalStatus: 'OPEN',
        currentOperationalShiftId: shift.id,
        currentOperationalSessionId: session.id,
        workProgress: 'In Progress',
        workProgressStatus: 'IN_PROGRESS',
      },
    });
    if (updated.count !== 1) throw new OperationalError('Permit changed before operational opening');

    await recordHistory(tx, {
      permitId: permit.id,
      category: 'SHIFT_OPERATIONAL',
      fromStatus: expectedStatus,
      toStatus: 'OPEN',
      action,
      reason: action === 'INITIAL_OPENING'
        ? 'PTWC confirmed initial opening and formal PTW requirements'
        : action === 'REISSUANCE'
          ? 'PTWC confirmed re-issuance for the next eligible operational shift'
          : 'PTWC reopened the same operational shift with a new session segment',
      details: JSON.stringify({ operationalShiftId: shift.id, operationalSessionId: session.id, shiftDate: window.shiftDate }),
      source: 'USER',
      actorId: actor.id,
      effectiveAt: at,
    });
    return tx.permitPlanning.findUnique({ where: { id: permit.id }, include: { currentOperationalShift: true } });
  });
}

async function closeOpenSession(tx, { permit, at, actorId = null, method, remarks, source }) {
  if (!permit.currentOperationalSessionId) throw new OperationalError('No open operational session exists');
  const session = await tx.operationalSession.findUnique({ where: { id: permit.currentOperationalSessionId } });
  if (!session || session.closedAt) throw new OperationalError('No open operational session exists');

  const closed = await tx.operationalSession.updateMany({
    where: { id: session.id, closedAt: null },
    data: {
      closedAt: at,
      closedBy: actorId,
      closingProgress: permit.progressPercentage ?? 0,
      closureMethod: method,
      remarks: remarks?.trim() || null,
    },
  });
  if (closed.count !== 1) throw new OperationalError('Operational session changed before closure');

  await tx.operationalShift.updateMany({
    where: { id: session.operationalShiftId, status: 'OPEN' },
    data: {
      status: 'TEMPORARILY_CLOSED',
      closedAt: at,
      closedBy: actorId,
      closingProgress: permit.progressPercentage ?? 0,
      closureMethod: method,
      remarks: remarks?.trim() || null,
    },
  });
}

export async function closeCurrentShift(client, { permitId, actor, at = new Date(), remarks, operationalSessionId }) {
  if (!remarks?.trim()) throw new OperationalError('Closure remarks are required', 400);
  return client.$transaction(async (tx) => {
    const permit = await lockedPermitFor(tx, permitId);
    if (!permit) throw new OperationalError('Permit not found', 404);
    assertPtwcScope(actor, permit);
    if (permit.lifecycleVerificationRequired || permit.lifecycleStatus !== 'ACTIVE'
        || permit.shiftOperationalStatus !== 'OPEN' || !isWithinApprovedValidity(permit, at)) {
      throw new OperationalError('Permit does not have an open operational session');
    }
    if (operationalSessionId && operationalSessionId !== permit.currentOperationalSessionId) {
      throw new OperationalError('The operational session changed. Refresh the permit.');
    }
    const shift = await tx.operationalShift.findUnique({ where: { id: permit.currentOperationalShiftId ?? 0 } });
    if (!shift || at >= shift.scheduledEnd) throw new OperationalError('The current shift has ended');
    await closeOpenSession(tx, { permit, at, actorId: actor.id, method: 'MANUAL', remarks, source: 'USER' });
    const updated = await tx.permitPlanning.updateMany({
      where: { id: permit.id, shiftOperationalStatus: 'OPEN', currentOperationalSessionId: permit.currentOperationalSessionId },
      data: { shiftOperationalStatus: 'TEMPORARILY_CLOSED', currentOperationalSessionId: null },
    });
    if (updated.count !== 1) throw new OperationalError('Permit changed before closure');
    await recordHistory(tx, {
      permitId: permit.id,
      category: 'SHIFT_OPERATIONAL',
      fromStatus: 'OPEN',
      toStatus: 'TEMPORARILY_CLOSED',
      action: 'MANUAL_TEMPORARY_CLOSURE',
      reason: remarks.trim(),
      source: 'USER',
      actorId: actor.id,
      effectiveAt: at,
    });
    for (const userId of await responsiblePtwcIds(tx, permit)) {
      await createNotification(tx, {
        userId,
        permitId: permit.id,
        operationalShiftId: permit.currentOperationalShiftId,
        type: 'TEMPORARY_SHIFT_CLOSURE',
        title: 'Shift temporarily closed',
        message: `Permit ${permit.permitNumber || permit.id} was temporarily closed by PTWC.`,
        dedupeKey: `permit:${permit.id}:shift:${permit.currentOperationalShiftId}:temporary-closure`,
      });
    }
    return tx.permitPlanning.findUnique({ where: { id: permit.id } });
  });
}

async function processOpenShifts(client, { at, limit }) {
  const result = { scanned: 0, temporaryClosed: 0, awaitingReissuance: 0, skipped: 0 };
  let cursor;
  while (true) {
    const shifts = await client.operationalShift.findMany({
      where: { status: 'OPEN', scheduledEnd: { lte: at } },
      include: { permit: true },
      orderBy: { id: 'asc' },
      take: limit,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (shifts.length === 0) break;
    result.scanned += shifts.length;
    cursor = shifts.at(-1).id;

    for (const shift of shifts) {
      const outcome = await client.$transaction(async (tx) => {
        const permit = await lockedPermitFor(tx, shift.permitId, ['ACTIVE']);
        if (!permit || permit.shiftOperationalStatus !== 'OPEN' || permit.currentOperationalShiftId !== shift.id) return 'skipped';
        if (!isWithinApprovedValidity(permit, shift.scheduledEnd)) return 'skipped';
        await closeOpenSession(tx, {
          permit,
          at: shift.scheduledEnd,
          method: 'AUTOMATIC_SHIFT_END',
          remarks: 'Automatic temporary closure at operational shift end',
          source: 'SYSTEM',
        });
        const nextStatus = 'TEMPORARILY_CLOSED';
        const updated = await tx.permitPlanning.updateMany({
          where: { id: permit.id, shiftOperationalStatus: 'OPEN', currentOperationalSessionId: permit.currentOperationalSessionId },
          data: { shiftOperationalStatus: nextStatus, currentOperationalSessionId: null },
        });
        if (updated.count !== 1) throw new OperationalError('Permit changed during automatic closure');
        await recordHistory(tx, {
          permitId: permit.id,
          category: 'SHIFT_OPERATIONAL',
          fromStatus: 'OPEN',
          toStatus: nextStatus,
          action: 'AUTOMATIC_TEMPORARY_CLOSURE',
          reason: 'Operational shift ended; cumulative progress preserved',
          details: JSON.stringify({ operationalShiftId: shift.id, closureMethod: 'AUTOMATIC_SHIFT_END' }),
          source: 'SYSTEM',
          effectiveAt: shift.scheduledEnd,
        });
        for (const userId of await responsiblePtwcIds(tx, permit)) {
          await createNotification(tx, {
            userId,
            permitId: permit.id,
            operationalShiftId: shift.id,
            type: 'TEMPORARY_SHIFT_CLOSURE',
            title: 'Shift temporarily closed',
            message: `Permit ${permit.permitNumber || permit.id} is temporarily closed.`,
            dedupeKey: `permit:${permit.id}:shift:${shift.id}:${nextStatus.toLowerCase()}`,
          });
        }
        return nextStatus;
      });
      if (outcome === 'skipped') result.skipped += 1;
      else if (outcome === 'AWAITING_REISSUANCE') result.awaitingReissuance += 1;
      else result.temporaryClosed += 1;
    }
    if (shifts.length < limit) break;
  }
  return result;
}

async function processAwaitingReissuance(client, { at, limit, configuration }) {
  const result = { scanned: 0, updated: 0, skipped: 0 };
  let cursor;
  while (true) {
    const permits = await client.permitPlanning.findMany({
      where: { lifecycleStatus: 'ACTIVE', shiftOperationalStatus: 'TEMPORARILY_CLOSED' },
      include: { currentOperationalShift: true },
      orderBy: { id: 'asc' },
      take: limit,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (permits.length === 0) break;
    result.scanned += permits.length;
    cursor = permits.at(-1).id;

    for (const permit of permits) {
      const outcome = await client.$transaction(async (tx) => {
        const current = await lockedPermitFor(tx, permit.id, ['ACTIVE']);
        if (!current || current.shiftOperationalStatus !== 'TEMPORARILY_CLOSED') return 'skipped';
        const currentShift = current.currentOperationalShiftId
          ? await tx.operationalShift.findUnique({ where: { id: current.currentOperationalShiftId } })
          : null;
        if (!current.workShift || !currentShift || !isShiftEnabled(configuration, current.workShift)) return 'skipped';
        if (!isWithinApprovedValidity(current, at)) return 'skipped';
        const next = nextShiftWindow(current.workShift, currentShift.shiftDate, at);
        if (at.getTime() < next.scheduledStart.getTime() || next.scheduledStart.getTime() >= current.approvedValidityEnd.getTime()) return 'skipped';
        const updated = await tx.permitPlanning.updateMany({
          where: { id: current.id, lifecycleStatus: 'ACTIVE', shiftOperationalStatus: 'TEMPORARILY_CLOSED' },
          data: { shiftOperationalStatus: 'AWAITING_REISSUANCE' },
        });
        if (updated.count !== 1) throw new OperationalError('Permit changed before re-issuance');
        await recordHistory(tx, {
          permitId: current.id,
          category: 'SHIFT_OPERATIONAL',
          fromStatus: 'TEMPORARILY_CLOSED',
          toStatus: 'AWAITING_REISSUANCE',
          action: 'NEXT_SHIFT_STARTED',
          reason: 'Next eligible operational shift started; PTWC re-issuance required',
          source: 'SYSTEM',
          effectiveAt: next.scheduledStart,
        });
        for (const userId of await responsiblePtwcIds(tx, current)) {
          await createNotification(tx, {
            userId,
            permitId: current.id,
            operationalShiftId: current.currentOperationalShiftId,
            type: 'AWAITING_REISSUANCE',
            title: 'Permit awaiting re-issuance',
            message: `Permit ${current.permitNumber || current.id} requires PTWC re-issuance confirmation.`,
            dedupeKey: `permit:${current.id}:shift:${current.currentOperationalShiftId}:awaiting-reissuance`,
          });
        }
        return 'updated';
      });
      if (outcome === 'updated') result.updated += 1;
      else result.skipped += 1;
    }
    if (permits.length < limit) break;
  }
  return result;
}

async function processCompliance(client, { at, limit }) {
  const result = { scanned: 0, missed: 0, reminders: 0, skipped: 0 };
  let cursor;
  while (true) {
    const records = await client.progressCompliance.findMany({
      where: {
        status: 'PENDING',
        OR: [
          { reminderAt: { lte: at }, dueAt: { gt: at } },
          { dueAt: { lte: at } },
        ],
      },
      include: { permit: true, shift: true },
      orderBy: { id: 'asc' },
      take: limit,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (records.length === 0) break;
    result.scanned += records.length;
    cursor = records.at(-1).id;

    for (const record of records) {
      const missed = record.dueAt.getTime() <= at.getTime();
      if (!missed && record.reminderSentAt) continue;
      const updated = await client.progressCompliance.updateMany({
        where: { id: record.id, status: 'PENDING' },
        data: missed
          ? { status: 'MISSED', missedAt: record.dueAt }
          : { reminderSentAt: at },
      });
      if (updated.count !== 1) {
        result.skipped += 1;
        continue;
      }
      if (missed) result.missed += 1;
      else result.reminders += 1;
      for (const userId of await responsiblePtwcIds(client, record.permit)) {
        await createNotification(client, {
          userId,
          permitId: record.permitId,
          operationalShiftId: record.operationalShiftId,
          type: missed ? 'MISSING_PROGRESS_UPDATE' : 'SHIFT_APPROACHING_COMPLETION',
          title: missed ? 'Missing shift progress update' : 'Shift progress update due soon',
          message: missed
            ? `No mandatory progress update was recorded for ${record.shift.shiftType} shift on ${shiftDateString(record.shift.shiftDate)}.`
            : `Please record cumulative progress for ${record.shift.shiftType} shift on ${shiftDateString(record.shift.shiftDate)}.`,
          dedupeKey: `compliance:${record.id}:${missed ? 'missed' : 'reminder'}`,
        });
      }
    }
    if (records.length < limit) break;
  }
  return result;
}

async function processExpirationReminders(client, { at, limit, configuration }) {
  const result = { scanned: 0, sent: 0 };
  const lead = configuration.reminderLeadMinutes * 60 * 1000;
  if (lead <= 0) return result;
  const threshold = new Date(at.getTime() + lead);
  let cursor;

  while (true) {
    const permits = await client.permitPlanning.findMany({
      where: {
        lifecycleStatus: { in: ['APPROVED', 'ACTIVE'] },
        approvedValidityEnd: { gt: at, lte: threshold },
      },
      orderBy: { id: 'asc' },
      take: limit,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (permits.length === 0) break;
    result.scanned += permits.length;
    cursor = permits.at(-1).id;

    for (const permit of permits) {
      for (const userId of await responsiblePtwcIds(client, permit)) {
        const dedupeKey = `permit:${permit.id}:approaching-expiration`;
        await createNotification(client, {
          userId,
          permitId: permit.id,
          type: 'APPROACHING_EXPIRATION',
          title: 'Permit mendekati kedaluwarsa',
          message: `Permit ${permit.permitNumber || permit.id} berakhir pada ${permit.approvedValidityEnd.toISOString()}. Segera selesaikan atau tutup permit sesuai kondisi aktual.`,
          dedupeKey,
        });
        result.sent += 1;
      }
    }
    if (permits.length < limit) break;
  }
  return result;
}

async function finishOperationalSchedule(client, { at, limit, configuration, openShifts }) {
  const activation = await reconcileActivatedPermits(client, { at, limit });
  const reissuance = await processAwaitingReissuance(client, { at, limit, configuration });
  const compliance = await processCompliance(client, { at, limit });
  return { activation, openShifts, reissuance, compliance };
}

export async function runOperationalScheduler(client, { at = new Date(), limit = 100 } = {}) {
  if (!Number.isInteger(limit) || limit < 1) throw new OperationalError('Scheduler limit must be a positive integer', 400);
  const configuration = await getConfiguration(client);
  const openShifts = await processOpenShifts(client, { at, limit });
  return finishOperationalSchedule(client, { at, limit, configuration, openShifts });
}

export async function runPermitScheduler(client, { at = new Date(), limit = 100 } = {}) {
  if (!Number.isInteger(limit) || limit < 1) throw new OperationalError('Scheduler limit must be a positive integer', 400);
  const configuration = await getConfiguration(client);
  const preExpiration = await processExpirationReminders(client, { at, limit, configuration });
  // Recover shift endings before expiring permits whose validity ended after the shift.
  const openShifts = await processOpenShifts(client, { at, limit });
  const lifecycle = await runLifecycleScheduler(client, { at, limit });
  const operational = await finishOperationalSchedule(client, { at, limit, configuration, openShifts });
  return { preExpiration, lifecycle, operational };
}

export async function getOperationalShiftWindow(shiftType, shiftDate, at = new Date()) {
  return getShiftWindow(shiftType, shiftDate, at);
}
