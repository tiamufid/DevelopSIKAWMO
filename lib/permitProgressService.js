import { isWithinApprovedValidity } from './permitLifecycle.js';

export class ProgressError extends Error {
  constructor(message, status = 409) {
    super(message);
    this.name = 'ProgressError';
    this.status = status;
  }
}

function validatePercentage(percentage) {
  if (!Number.isInteger(percentage) || percentage < 0 || percentage > 100) {
    throw new ProgressError('Progress percentage must be an integer between 0 and 100', 400);
  }
}

function assertPtwcScope(actor, permit) {
  if (actor?.role !== 'PTWC') throw new ProgressError('Responsible PTWC confirmation is required', 403);
  if (permit.userId !== actor.id && permit.ptwcAssignedBy !== actor.id) {
    throw new ProgressError('You are not allowed to update this permit', 403);
  }
}

async function lockPermit(tx, permitId) {
  await tx.$queryRaw`SELECT id FROM permit_planning WHERE id = ${permitId} FOR UPDATE`;
  return tx.permitPlanning.findUnique({
    where: { id: permitId },
    include: {
      currentOperationalShift: true,
      currentOperationalSession: true,
    },
  });
}

async function resolveProgressShift(tx, permit, operationalShiftId, at) {
  if (permit.shiftOperationalStatus === 'OPEN' && permit.currentOperationalSessionId) {
    if (!permit.currentOperationalShift || !permit.currentOperationalSession) {
      throw new ProgressError('Open operational session records are incomplete', 409);
    }
    if (operationalShiftId && operationalShiftId !== permit.currentOperationalShift.id) {
      throw new ProgressError('The selected shift is not the current open shift', 409);
    }
    return {
      shift: permit.currentOperationalShift,
      session: permit.currentOperationalSession,
      historical: false,
    };
  }

  if (!operationalShiftId) throw new ProgressError('Select an opened operational shift for progress reporting', 400);
  const shift = await tx.operationalShift.findFirst({
    where: { id: operationalShiftId, permitId: permit.id, openedAt: { not: null } },
  });
  if (!shift) throw new ProgressError('Opened operational shift not found', 404);
  if (!['ACTIVE', 'EXPIRED'].includes(permit.lifecycleStatus)) {
    throw new ProgressError('Progress cannot be reported on this permit', 409);
  }
  if (permit.lifecycleStatus === 'ACTIVE' && !isWithinApprovedValidity(permit, at)) {
    throw new ProgressError('Progress cannot be reported outside approved validity', 409);
  }
  return { shift, session: null, historical: true };
}

async function updateCompliance(tx, { permit, shift, update, at }) {
  const compliance = await tx.progressCompliance.findUnique({ where: { operationalShiftId: shift.id } });
  if (!compliance) return null;
  const late = at.getTime() > compliance.dueAt.getTime();
  if (late) {
    await tx.progressCompliance.updateMany({
      where: { id: compliance.id },
      data: {
        ...(compliance.status === 'PENDING' ? { status: 'MISSED', missedAt: compliance.dueAt } : {}),
        ...(compliance.lateReportedAt ? {} : { lateReportedAt: at }),
        ...(compliance.lateProgressUpdateId ? {} : { lateProgressUpdateId: update.id }),
      },
    });
  } else {
    await tx.progressCompliance.updateMany({
      where: { id: compliance.id, status: 'PENDING', firstProgressUpdateId: null },
      data: {
        status: 'ON_TIME',
        firstProgressUpdateId: update.id,
      },
    });
  }
  return tx.progressCompliance.findUnique({ where: { id: compliance.id } });
}

export async function recordPermitProgress(client, {
  permitId,
  actor,
  percentage,
  remarks,
  operationalShiftId = null,
  at = new Date(),
}) {
  validatePercentage(percentage);
  if (!remarks?.trim()) throw new ProgressError('Progress remarks are required', 400);

  return client.$transaction(async (tx) => {
    const permit = await lockPermit(tx, permitId);
    if (!permit) throw new ProgressError('Permit not found', 404);
    assertPtwcScope(actor, permit);
    if (!['ACTIVE', 'EXPIRED'].includes(permit.lifecycleStatus)) throw new ProgressError('Permit is not Active', 409);
    if (permit.lifecycleStatus === 'ACTIVE' && !isWithinApprovedValidity(permit, at)) {
      throw new ProgressError('Permit is outside approved validity', 409);
    }
    if (permit.lifecycleStatus === 'EXPIRED' && percentage === 100) {
      throw new ProgressError('An expired permit cannot be reported as completed', 409);
    }
    if (permit.progressPercentage === 100 || permit.workProgressStatus === 'COMPLETED') {
      throw new ProgressError('Confirm permanent completion before recording further progress', 409);
    }

    const target = await resolveProgressShift(tx, permit, operationalShiftId, at);
    const previousPercentage = permit.progressPercentage ?? 0;
    if (percentage < previousPercentage) {
      throw new ProgressError('Downward progress correction requires an authorized Admin correction', 403);
    }

    const update = await tx.progressUpdate.create({
      data: {
        permitId: permit.id,
        operationalShiftId: target.shift.id,
        operationalSessionId: target.session?.id ?? null,
        previousPercentage,
        newPercentage: percentage,
        remarks: remarks.trim(),
        actualUpdatedAt: at,
        updatedBy: actor.id,
      },
    });

    const workProgress = permit.lifecycleStatus === 'EXPIRED'
      ? 'Incomplete'
      : percentage === 100 ? 'Completed' : 'In Progress';
    const workProgressStatus = permit.lifecycleStatus === 'EXPIRED'
      ? 'INCOMPLETE'
      : percentage === 100 ? 'COMPLETED' : 'IN_PROGRESS';
    const updated = await tx.permitPlanning.updateMany({
      where: {
        id: permit.id,
        lifecycleStatus: permit.lifecycleStatus,
        progressPercentage: previousPercentage,
        ...(target.session ? { currentOperationalSessionId: target.session.id } : {}),
      },
      data: {
        progressPercentage: percentage,
        workProgress,
        workProgressStatus,
      },
    });
    if (updated.count !== 1) throw new ProgressError('Permit progress changed before the update was saved');

    const compliance = await updateCompliance(tx, { permit, shift: target.shift, update, at });
    const late = compliance ? at.getTime() > compliance.dueAt.getTime() : target.historical;
    await tx.permitStatusHistory.create({
      data: {
        permitId: permit.id,
        category: 'WORK_PROGRESS',
        fromStatus: permit.workProgressStatus,
        toStatus: workProgressStatus,
        action: late ? 'LATE_PROGRESS_REPORTED' : 'PROGRESS_UPDATED',
        previousProgress: previousPercentage,
        newProgress: percentage,
        reason: remarks.trim(),
        details: JSON.stringify({
          progressUpdateId: update.id,
          operationalShiftId: target.shift.id,
          operationalSessionId: target.session?.id ?? null,
          complianceStatus: compliance?.status ?? null,
        }),
        source: 'USER',
        actorId: actor.id,
        effectiveAt: at,
      },
    });

    return {
      permit: await tx.permitPlanning.findUnique({ where: { id: permit.id } }),
      update,
      compliance,
      completionRequired: percentage === 100,
      late,
    };
  });
}

export async function correctPermitProgress(client, {
  permitId,
  actor,
  percentage,
  correctionOfId,
  reason,
  at = new Date(),
}) {
  validatePercentage(percentage);
  if (actor?.role !== 'ADMIN') throw new ProgressError('Admin authorization is required', 403);
  if (!reason?.trim()) throw new ProgressError('Correction reason is required', 400);
  if (!Number.isInteger(correctionOfId)) throw new ProgressError('A referenced progress update is required', 400);

  return client.$transaction(async (tx) => {
    const permit = await lockPermit(tx, permitId);
    if (!permit) throw new ProgressError('Permit not found', 404);
    if (!['ACTIVE', 'EXPIRED'].includes(permit.lifecycleStatus)) {
      throw new ProgressError('Correction is only available for Active or Expired permits', 409);
    }
    const reference = await tx.progressUpdate.findFirst({
      where: { id: correctionOfId, permitId: permit.id },
    });
    if (!reference) throw new ProgressError('Referenced progress update not found', 404);
    const previousPercentage = permit.progressPercentage ?? 0;
    if (percentage >= previousPercentage) {
      throw new ProgressError('Admin correction must reduce the current cumulative percentage', 400);
    }

    const update = await tx.progressUpdate.create({
      data: {
        permitId: permit.id,
        previousPercentage,
        newPercentage: percentage,
        remarks: reason.trim(),
        actualUpdatedAt: at,
        updatedBy: actor.id,
        isCorrection: true,
        correctionOfId: reference.id,
        correctionReason: reason.trim(),
      },
    });
    const workProgressStatus = permit.lifecycleStatus === 'EXPIRED' ? 'INCOMPLETE' : 'IN_PROGRESS';
    const updated = await tx.permitPlanning.updateMany({
      where: { id: permit.id, lifecycleStatus: permit.lifecycleStatus, progressPercentage: previousPercentage },
      data: {
        progressPercentage: percentage,
        workProgress: permit.lifecycleStatus === 'EXPIRED' ? 'Incomplete' : 'In Progress',
        workProgressStatus,
      },
    });
    if (updated.count !== 1) throw new ProgressError('Permit progress changed before correction');

    await tx.permitStatusHistory.create({
      data: {
        permitId: permit.id,
        category: 'WORK_PROGRESS',
        fromStatus: permit.workProgressStatus,
        toStatus: workProgressStatus,
        action: 'ADMIN_PROGRESS_CORRECTION',
        previousProgress: previousPercentage,
        newProgress: percentage,
        reason: reason.trim(),
        details: JSON.stringify({ correctionOfId: reference.id, progressUpdateId: update.id }),
        source: 'USER',
        actorId: actor.id,
        effectiveAt: at,
      },
    });
    return {
      permit: await tx.permitPlanning.findUnique({ where: { id: permit.id } }),
      update,
    };
  });
}
