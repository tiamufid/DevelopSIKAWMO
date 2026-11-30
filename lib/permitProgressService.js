import { isWithinApprovedValidity, needsOperationalVerification } from './permitLifecycle.js';
import { confirmPermitCompletion } from './permitLifecycleService.js';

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
  operationalSessionId = null,
  at = new Date(),
  confirmCompletion = false,
}) {
  validatePercentage(percentage);
  if (percentage === 100 && confirmCompletion !== true) throw new ProgressError('Explicit permanent completion confirmation is required', 400);
  if (typeof remarks !== 'string' || !remarks.trim()) throw new ProgressError('Progress remarks are required', 400);

  const save = async (tx) => {
    const permit = await lockPermit(tx, permitId);
    if (!permit) throw new ProgressError('Permit not found', 404);
    assertPtwcScope(actor, permit);
    if (needsOperationalVerification(permit) || permit.lifecycleStatus !== 'ACTIVE'
        || permit.shiftOperationalStatus !== 'OPEN' || !isWithinApprovedValidity(permit, at)) {
      throw new ProgressError('An active, verified permit with an open shift is required');
    }
    const shift = permit.currentOperationalShift;
    const session = permit.currentOperationalSession;
    if (!shift || !session || session.closedAt || session.operationalShiftId !== shift.id
        || at < shift.scheduledStart || at >= shift.scheduledEnd) {
      throw new ProgressError('An eligible open operational session is required');
    }
    if ((operationalShiftId && operationalShiftId !== shift.id)
        || (operationalSessionId && operationalSessionId !== session.id)) {
      throw new ProgressError('The operational session changed. Refresh the permit.');
    }
    if (permit.progressPercentage === 100 || permit.workProgressStatus === 'COMPLETED') {
      throw new ProgressError('Further progress updates are unavailable');
    }
    const previousPercentage = permit.progressPercentage ?? 0;
    if (percentage < previousPercentage) {
      throw new ProgressError('Downward progress correction requires an authorized Admin correction', 403);
    }

    const update = await tx.progressUpdate.create({
      data: {
        permitId: permit.id,
        operationalShiftId: shift.id,
        operationalSessionId: session.id,
        previousPercentage,
        newPercentage: percentage,
        remarks: remarks.trim(),
        actualUpdatedAt: at,
        updatedBy: actor.id,
      },
    });

    const workProgress = percentage === 100 ? 'Completed' : 'In Progress';
    const workProgressStatus = percentage === 100 ? 'COMPLETED' : 'IN_PROGRESS';
    const updated = await tx.permitPlanning.updateMany({
      where: {
        id: permit.id,
        lifecycleStatus: permit.lifecycleStatus,
        progressPercentage: permit.progressPercentage,
        currentOperationalSessionId: session.id,
      },
      data: {
        progressPercentage: percentage,
        workProgress,
        workProgressStatus,
      },
    });
    if (updated.count !== 1) throw new ProgressError('Permit progress changed before the update was saved');

    const compliance = await updateCompliance(tx, { permit, shift: shift, update, at });
    const late = Boolean(compliance && at > compliance.dueAt);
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
          operationalShiftId: shift.id,
          operationalSessionId: session.id,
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
      late,
    };
  };
  if (percentage < 100) return client.$transaction(save);

  let progress;
  const result = await confirmPermitCompletion(client, {
    permitId,
    actor,
    at,
    recordProgress: async (tx) => { progress = await save(tx); },
  });
  if (result.error) throw new ProgressError(result.error, result.status ?? (result.error === 'NOT_FOUND' ? 404 : 409));
  return { ...progress, permit: result.permit };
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
    if (permit.lifecycleStatus !== 'ACTIVE' || permit.lifecycleVerificationRequired || !isWithinApprovedValidity(permit, at)) {
      throw new ProgressError('Correction requires a verified Active permit within approved validity', 409);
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
    const workProgressStatus = 'IN_PROGRESS';
    const updated = await tx.permitPlanning.updateMany({
      where: { id: permit.id, lifecycleStatus: permit.lifecycleStatus, progressPercentage: previousPercentage },
      data: {
        progressPercentage: percentage,
        workProgress: 'In Progress',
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
