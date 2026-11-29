import {
  WORK_PROGRESS_STATUS_BY_LABEL,
  canTransitionLifecycle,
  completionEligibility,
  evaluateLifecycleTiming,
  isRecoverableCompletion,
  legacyStatusForLifecycle,
} from './permitLifecycle.js';

export class LifecycleError extends Error {
  constructor(message, status = 409) {
    super(message);
    this.name = 'LifecycleError';
    this.status = status;
  }
}

export async function recordStatusHistory(client, entry) {
  return client.permitStatusHistory.create({
    data: {
      permitId: entry.permitId,
      category: entry.category,
      fromStatus: entry.fromStatus ?? null,
      toStatus: entry.toStatus,
      reason: entry.reason ?? null,
      details: entry.details ?? null,
      source: entry.source || 'USER',
      actorId: entry.actorId ?? null,
      action: entry.action ?? null,
      previousProgress: entry.previousProgress ?? null,
      newProgress: entry.newProgress ?? null,
      effectiveAt: entry.effectiveAt ?? entry.createdAt ?? null,
      ...(entry.createdAt ? { createdAt: entry.createdAt } : {}),
    },
  });
}

async function closeOperationalState(tx, permit, transition) {
  const { toStatus, at, actorId, source, reason } = transition;
  const method = toStatus === 'CLOSED'
    ? 'PERMANENT_COMPLETION'
    : toStatus === 'EXPIRED'
      ? 'EXPIRATION'
      : 'CANCELLATION';
  const session = permit.currentOperationalSessionId
    ? await tx.operationalSession.findUnique({ where: { id: permit.currentOperationalSessionId } })
    : null;
  if (session && !session.closedAt) {
    await tx.operationalSession.updateMany({
      where: { id: session.id, closedAt: null },
      data: {
        closedAt: at,
        closedBy: actorId,
        closingProgress: permit.progressPercentage ?? 0,
        closureMethod: method,
        remarks: reason,
      },
    });
  }
  if (permit.currentOperationalShiftId) {
    await tx.operationalShift.updateMany({
      where: { id: permit.currentOperationalShiftId, status: { not: 'CLOSED' } },
      data: {
        status: 'CLOSED',
        closedAt: at,
        closedBy: actorId,
        closingProgress: permit.progressPercentage ?? 0,
        closureMethod: method,
        remarks: reason,
      },
    });
  }
  if (session || permit.shiftOperationalStatus === 'OPEN') {
    await recordStatusHistory(tx, {
      permitId: permit.id,
      category: 'SHIFT_OPERATIONAL',
      fromStatus: permit.shiftOperationalStatus,
      toStatus: 'CLOSED',
      action: `LIFECYCLE_${toStatus}`,
      previousProgress: permit.progressPercentage,
      newProgress: permit.progressPercentage,
      reason,
      source,
      actorId,
      effectiveAt: at,
    });
  }
  if (toStatus === 'CLOSED' || toStatus === 'EXPIRED') {
    const ids = [...new Set([permit.userId, permit.ptwcAssignedBy].filter((id) => id != null))];
    const ptwcUsers = ids.length
      ? await tx.user.findMany({ where: { id: { in: ids }, role: 'PTWC' }, select: { id: true } })
      : [];
    for (const user of ptwcUsers) {
      const dedupeKey = `permit:${permit.id}:${toStatus.toLowerCase()}:user:${user.id}`;
      await tx.notification.upsert({
        where: { dedupeKey },
        update: {},
        create: {
          userId: user.id,
          permitId: permit.id,
          type: toStatus === 'CLOSED' ? 'PERMIT_CLOSED' : 'PERMIT_EXPIRED',
          title: toStatus === 'CLOSED' ? 'Permit permanently closed' : 'Permit expired',
          message: `Permit ${permit.permitNumber || permit.id} is ${toStatus === 'CLOSED' ? 'permanently closed' : 'expired'}.`,
          dedupeKey,
        },
      });
    }
  }
}

export async function updatePermitWithHistory(client, { permitId, where = {}, data, history = [], notifications = [] }) {
  return client.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM permit_planning WHERE id = ${permitId} FOR UPDATE`;
    const terminalStatus = ['CLOSED', 'EXPIRED', 'CANCELLED'].includes(data.lifecycleStatus)
      ? data.lifecycleStatus
      : null;
    const existing = terminalStatus
      ? await tx.permitPlanning.findUnique({ where: { id: permitId } })
      : null;
    const transitionData = terminalStatus
      ? {
          ...data,
          shiftOperationalStatus: 'CLOSED',
          currentOperationalShiftId: null,
          currentOperationalSessionId: null,
          ...(terminalStatus === 'EXPIRED' ? { workProgressStatus: 'INCOMPLETE', workProgress: 'Incomplete' } : {}),
        }
      : data;
    const updated = await tx.permitPlanning.updateMany({
      where: { id: permitId, ...where },
      data: transitionData,
    });
    if (updated.count !== 1) return null;

    if (terminalStatus && existing) {
      const at = data.closedAt || data.expiredAt || data.cancelledAt || new Date();
      await closeOperationalState(tx, existing, {
        toStatus: terminalStatus,
        at,
        actorId: history[0]?.actorId ?? null,
        source: history[0]?.source || 'USER',
        reason: history[0]?.reason || null,
      });
    }

    for (const entry of history) {
      await recordStatusHistory(tx, { permitId, ...entry });
    }

    for (const notification of notifications) {
      const users = await tx.user.findMany({
        where: { role: { in: notification.roles } },
        select: { id: true },
      });
      for (const user of users) {
        await tx.notification.upsert({
          where: { dedupeKey: `${notification.dedupeKey}:user:${user.id}` },
          update: {},
          create: {
            userId: user.id,
            permitId,
            type: notification.type,
            title: notification.title,
            message: notification.message,
            dedupeKey: `${notification.dedupeKey}:user:${user.id}`,
          },
        });
      }
    }

    return tx.permitPlanning.findUnique({ where: { id: permitId } });
  });
}

export async function transitionLifecycle(client, {
  permitId,
  expectedStatus,
  toStatus,
  data = {},
  actorId = null,
  source = 'USER',
  reason = null,
  details = null,
  createdAt = null,
}) {
  if (!canTransitionLifecycle(expectedStatus, toStatus)) {
    throw new LifecycleError(`Invalid lifecycle transition: ${expectedStatus} -> ${toStatus}`);
  }

  return updatePermitWithHistory(client, {
    permitId,
    where: { lifecycleStatus: expectedStatus },
    data: {
      ...data,
      lifecycleStatus: toStatus,
      status: data.status || legacyStatusForLifecycle(toStatus),
    },
    history: [{
      category: 'LIFECYCLE',
      fromStatus: expectedStatus,
      toStatus,
      reason,
      details,
      source,
      actorId,
      createdAt,
    }],
  });
}

export async function submitPermitToPTWC(client, { permitId, actorId }) {
  return updatePermitWithHistory(client, {
    permitId,
    where: { status: 'DRAFT', lifecycleStatus: 'DRAFT' },
    data: { status: 'PENDING_PTWC' },
    history: [{
      category: 'APPROVAL',
      fromStatus: 'DRAFT',
      toStatus: 'PENDING_PTWC',
      reason: 'PA request submitted for PTWC review',
      actorId,
    }],
    notifications: [{
      roles: ['PTWC'],
      type: 'PENDING_APPROVAL',
      title: 'Permit menunggu review PTWC',
      message: `Permit #${permitId} menunggu review dan pelengkapan PTWC.`,
      dedupeKey: `permit:${permitId}:pending-ptwc`,
    }],
  });
}

export async function submitPermitForApproval(client, {
  permitId,
  expectedStatus,
  actorId,
  ptwcAssignment = false,
}) {
  if (!['DRAFT', 'PENDING_PTWC'].includes(expectedStatus)) {
    throw new LifecycleError('Only draft permits can be submitted for approval', 400);
  }

  return updatePermitWithHistory(client, {
    permitId,
    where: { status: expectedStatus, lifecycleStatus: 'DRAFT' },
    data: {
      status: 'PENDING_AA_APPROVAL',
      lifecycleStatus: 'PENDING_APPROVAL',
      ...(ptwcAssignment ? { ptwcAssignedBy: actorId, ptwcAssignedAt: new Date() } : {}),
    },
    history: [
      {
        category: 'APPROVAL',
        fromStatus: expectedStatus,
        toStatus: 'PENDING_AA_APPROVAL',
        reason: 'Permit submitted for AA approval',
        actorId,
      },
      {
        category: 'LIFECYCLE',
        fromStatus: 'DRAFT',
        toStatus: 'PENDING_APPROVAL',
        reason: 'Permit entered approval lifecycle',
        actorId,
      },
    ],
    notifications: [{
      roles: ['AA'],
      type: 'PENDING_APPROVAL',
      title: 'Permit menunggu approval AA',
      message: `Permit #${permitId} menunggu persetujuan Area Authority.`,
      dedupeKey: `permit:${permitId}:pending-aa`,
    }],
  });
}

function approvalStatuses(role) {
  if (role === 'AA') return ['SUBMITTED', 'PENDING_AA_APPROVAL'];
  if (role === 'SC') return ['PENDING_SC_APPROVAL', 'AA_APPROVED'];
  return [];
}

export async function approvePermit(client, { permitId, role, actorId, comments = null }) {
  const permit = await client.permitPlanning.findUnique({ where: { id: permitId } });
  if (!permit) return { error: 'NOT_FOUND' };
  if (permit.lifecycleStatus !== 'PENDING_APPROVAL') {
    return { error: 'INVALID_STATE' };
  }

  const allowedStatuses = approvalStatuses(role);
  if (!allowedStatuses.includes(permit.status)) return { error: 'INVALID_STATE' };

  if (role === 'AA') {
    const updated = await updatePermitWithHistory(client, {
      permitId,
      where: { status: { in: allowedStatuses }, lifecycleStatus: 'PENDING_APPROVAL' },
      data: {
        aaApprovedBy: actorId,
        aaApprovedAt: new Date(),
        aaComments: comments || null,
        status: 'PENDING_SC_APPROVAL',
      },
      history: [{
        category: 'APPROVAL',
        fromStatus: permit.status,
        toStatus: 'PENDING_SC_APPROVAL',
        reason: 'AA approval recorded',
        actorId,
      }],
      notifications: [{
        roles: ['SC'],
        type: 'PENDING_APPROVAL',
        title: 'Permit menunggu approval SC',
        message: `Permit ${permit.permitNumber || `#${permitId}`} telah disetujui AA dan menunggu persetujuan Site Controller.`,
        dedupeKey: `permit:${permitId}:pending-sc`,
      }],
    });
    return { permit: updated, conflict: !updated };
  }

  if (role === 'SC') {
    const start = new Date(permit.startDate);
    const end = new Date(permit.endDate);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) {
      throw new LifecycleError('Approved validity requires valid planned dates', 400);
    }

    const updated = await updatePermitWithHistory(client, {
      permitId,
      where: { status: { in: allowedStatuses }, lifecycleStatus: 'PENDING_APPROVAL' },
      data: {
        scApprovedBy: actorId,
        scApprovedAt: new Date(),
        scComments: comments || null,
        status: 'FULLY_APPROVED',
        lifecycleStatus: 'APPROVED',
        approvedValidityStart: start,
        approvedValidityEnd: end,
      },
      history: [
        {
          category: 'APPROVAL',
          fromStatus: permit.status,
          toStatus: 'FULLY_APPROVED',
          reason: 'SC approval recorded',
          actorId,
        },
        {
          category: 'LIFECYCLE',
          fromStatus: 'PENDING_APPROVAL',
          toStatus: 'APPROVED',
          reason: 'AA and SC approvals complete; activation awaits approved validity',
          actorId,
        },
      ],
    });
    return { permit: updated, conflict: !updated };
  }

  return { error: 'INVALID_ROLE' };
}

export async function rejectPermit(client, { permitId, role, actorId, rejectionReason }) {
  const permit = await client.permitPlanning.findUnique({ where: { id: permitId } });
  if (!permit) return { error: 'NOT_FOUND' };
  if (permit.lifecycleStatus !== 'PENDING_APPROVAL') return { error: 'INVALID_STATE' };

  const allowedStatuses = approvalStatuses(role);
  if (!allowedStatuses.includes(permit.status)) return { error: 'INVALID_STATE' };

  const rejectedStatus = role === 'AA' ? 'REJECTED_BY_AA' : 'REJECTED_BY_SC';
  const updated = await updatePermitWithHistory(client, {
    permitId,
    where: { status: { in: allowedStatuses }, lifecycleStatus: 'PENDING_APPROVAL' },
    data: {
      status: rejectedStatus,
      lifecycleStatus: 'REJECTED',
      rejectedBy: actorId,
      rejectedAt: new Date(),
      rejectionReason,
    },
    history: [
      {
        category: 'APPROVAL',
        fromStatus: permit.status,
        toStatus: rejectedStatus,
        reason: rejectionReason,
        actorId,
      },
      {
        category: 'LIFECYCLE',
        fromStatus: 'PENDING_APPROVAL',
        toStatus: 'REJECTED',
        reason: rejectionReason,
        actorId,
      },
    ],
  });

  return { permit: updated, conflict: !updated };
}

export async function updateWorkProgress(client, {
  permitId,
  actorId,
  workProgress,
  progressPercentage,
}) {
  if (!WORK_PROGRESS_STATUS_BY_LABEL[workProgress]) {
    throw new LifecycleError('Invalid work progress value', 400);
  }
  if (progressPercentage !== undefined && (!Number.isInteger(progressPercentage) || progressPercentage < 0 || progressPercentage > 100)) {
    throw new LifecycleError('Progress percentage must be an integer between 0 and 100', 400);
  }

  const permit = await client.permitPlanning.findUnique({ where: { id: permitId } });
  if (!permit) return { error: 'NOT_FOUND' };
  if (permit.lifecycleStatus !== 'ACTIVE') return { error: 'NOT_ACTIVE' };
  if (permit.workProgress === 'Completed' || permit.workProgressStatus === 'COMPLETED') {
    return { error: 'ALREADY_COMPLETED' };
  }

  const nextPercentage = workProgress === 'Completed'
    ? 100
    : (progressPercentage ?? permit.progressPercentage ?? 0);
  const workProgressStatus = WORK_PROGRESS_STATUS_BY_LABEL[workProgress];
  const updated = await updatePermitWithHistory(client, {
    permitId,
    where: {
      lifecycleStatus: 'ACTIVE',
      workProgress: { not: 'Completed' },
      workProgressStatus: { not: 'COMPLETED' },
    },
    data: {
      workProgress,
      workProgressStatus,
      progressPercentage: nextPercentage,
    },
    history: [{
      category: 'WORK_PROGRESS',
      fromStatus: permit.workProgressStatus || WORK_PROGRESS_STATUS_BY_LABEL[permit.workProgress] || 'NEW_PERMIT',
      toStatus: workProgressStatus,
      reason: 'PTWC work progress update',
      details: JSON.stringify({ workProgress, progressPercentage: nextPercentage }),
      actorId,
    }],
  });

  return { permit: updated, conflict: !updated };
}

export async function confirmPermitCompletion(client, { permitId, actor, at = new Date() }) {
  const permit = await client.permitPlanning.findUnique({ where: { id: permitId } });
  if (!permit) return { error: 'NOT_FOUND' };

  const eligibility = completionEligibility(permit, actor, at);
  if (!eligibility.eligible) {
    return { error: eligibility.reason, status: eligibility.reason === 'PERMIT_ACCESS_DENIED' ? 403 : 409 };
  }

  const updated = await updatePermitWithHistory(client, {
    permitId,
    where: {
      lifecycleStatus: 'ACTIVE',
      progressPercentage: 100,
      workProgressStatus: 'COMPLETED',
      approvedValidityStart: { lte: at },
      approvedValidityEnd: { gt: at },
    },
    data: {
      lifecycleStatus: 'CLOSED',
      status: 'CLOSED',
      closedAt: at,
      completionConfirmedAt: at,
      completionConfirmedBy: actor.id,
    },
    history: [{
      category: 'LIFECYCLE',
      fromStatus: 'ACTIVE',
      toStatus: 'CLOSED',
      reason: 'PTWC confirmed 100% completion within approved validity',
      details: JSON.stringify({ completionConfirmedAt: at.toISOString(), progressPercentage: 100 }),
      actorId: actor.id,
    }],
  });

  return { permit: updated, conflict: !updated };
}

export async function cancelPermit(client, { permitId, actorId, expectedStatus, reason }) {
  if (!reason?.trim()) throw new LifecycleError('Cancellation reason is required', 400);
  return transitionLifecycle(client, {
    permitId,
    expectedStatus,
    toStatus: 'CANCELLED',
    actorId,
    reason: reason.trim(),
    data: { cancelledAt: new Date() },
  });
}

export async function runLifecycleScheduler(client, { at = new Date(), limit = 100 } = {}) {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new LifecycleError('Scheduler limit must be a positive integer', 400);
  }

  const result = { scanned: 0, activated: 0, expired: 0, closed: 0, skipped: 0 };
  let cursor;

  while (true) {
    const candidates = await client.permitPlanning.findMany({
      where: {
        lifecycleStatus: { in: ['APPROVED', 'ACTIVE'] },
        OR: [
          { lifecycleStatus: 'APPROVED', approvedValidityStart: { lte: at } },
          { lifecycleStatus: 'APPROVED', approvedValidityEnd: { lte: at } },
          { lifecycleStatus: 'ACTIVE', approvedValidityEnd: { lte: at } },
          { lifecycleStatus: 'ACTIVE', completionConfirmedAt: { not: null } },
        ],
      },
      include: { completionConfirmer: { select: { role: true } } },
      orderBy: { id: 'asc' },
      take: limit,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (candidates.length === 0) break;
    result.scanned += candidates.length;
    cursor = candidates.at(-1).id;

    for (const permit of candidates) {
      if (isRecoverableCompletion(permit)) {
        const closed = await transitionLifecycle(client, {
          permitId: permit.id,
          expectedStatus: 'ACTIVE',
          toStatus: 'CLOSED',
          source: 'SYSTEM',
          actorId: permit.completionConfirmedBy,
          reason: 'Recovered valid PTWC-confirmed completion before expiration',
          data: {
            closedAt: permit.completionConfirmedAt,
            completionConfirmedAt: permit.completionConfirmedAt,
            completionConfirmedBy: permit.completionConfirmedBy,
          },
        });
        if (closed) result.closed += 1;
        else result.skipped += 1;
        continue;
      }

      const timing = evaluateLifecycleTiming(permit, at);
      if (!timing) {
        result.skipped += 1;
        continue;
      }

      const updated = await transitionLifecycle(client, {
        permitId: permit.id,
        expectedStatus: permit.lifecycleStatus,
        toStatus: timing.toStatus,
        source: 'SYSTEM',
        reason: timing.reason,
        data: timing.toStatus === 'ACTIVE'
          ? { activatedAt: at }
          : { expiredAt: at },
      });

      if (!updated) {
        result.skipped += 1;
      } else if (timing.toStatus === 'ACTIVE') {
        result.activated += 1;
      } else {
        result.expired += 1;
      }
    }

    if (candidates.length < limit) break;
  }

  return result;
}
