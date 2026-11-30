export const TERMINAL_LIFECYCLE_STATUSES = ['CLOSED', 'EXPIRED', 'CANCELLED', 'REJECTED'];

export const LIFECYCLE_TRANSITIONS = {
  DRAFT: ['PENDING_APPROVAL', 'CANCELLED'],
  PENDING_APPROVAL: ['APPROVED', 'REJECTED', 'CANCELLED'],
  APPROVED: ['ACTIVE', 'EXPIRED', 'CANCELLED'],
  ACTIVE: ['CLOSED', 'EXPIRED', 'CANCELLED'],
  CLOSED: [],
  EXPIRED: [],
  CANCELLED: [],
  REJECTED: [],
};

export const LEGACY_TO_LIFECYCLE = {
  DRAFT: 'DRAFT',
  PENDING_PTWC: 'DRAFT',
  SUBMITTED: 'PENDING_APPROVAL',
  PENDING_AA_APPROVAL: 'PENDING_APPROVAL',
  PENDING_SC_APPROVAL: 'PENDING_APPROVAL',
  AA_APPROVED: 'PENDING_APPROVAL',
  FULLY_APPROVED: 'APPROVED',
  ACTIVE: 'ACTIVE',
  COMPLETED: 'CLOSED',
  CLOSED: 'CLOSED',
  EXPIRED: 'EXPIRED',
  CANCELLED: 'CANCELLED',
  REJECTED_BY_AA: 'REJECTED',
  REJECTED_BY_SC: 'REJECTED',
};

export const WORK_PROGRESS_STATUS_BY_LABEL = {
  'New Permit': 'NEW_PERMIT',
  'In Progress': 'IN_PROGRESS',
  Suspend: 'SUSPEND',
  Completed: 'COMPLETED',
};

export function isTerminalLifecycleStatus(status) {
  return TERMINAL_LIFECYCLE_STATUSES.includes(status);
}

export function hasPrintablePermitApproval(permit) {
  return ['FULLY_APPROVED', 'ACTIVE', 'COMPLETED', 'CLOSED'].includes(permit.status)
    || (['EXPIRED', 'CANCELLED'].includes(permit.lifecycleStatus)
      && Boolean(permit.scApprovedAt || isValidApprovedValidity(permit)));
}

export function needsOperationalVerification(permit) {
  return ['APPROVED', 'ACTIVE'].includes(permit.lifecycleStatus)
    && (permit.lifecycleVerificationRequired || !permit.workShift || permit.progressPercentage == null || !isValidApprovedValidity(permit));
}

export function canTransitionLifecycle(fromStatus, toStatus) {
  return Boolean(LIFECYCLE_TRANSITIONS[fromStatus]?.includes(toStatus));
}

export function lifecycleFromLegacyStatus(status) {
  return LEGACY_TO_LIFECYCLE[status] || null;
}

export function legacyStatusForLifecycle(lifecycleStatus, currentStatus = null) {
  switch (lifecycleStatus) {
    case 'APPROVED':
      return 'FULLY_APPROVED';
    case 'ACTIVE':
      return 'ACTIVE';
    case 'CLOSED':
      return 'CLOSED';
    case 'EXPIRED':
      return 'EXPIRED';
    case 'CANCELLED':
      return 'CANCELLED';
    case 'REJECTED':
      return currentStatus === 'REJECTED_BY_SC' ? 'REJECTED_BY_SC' : 'REJECTED_BY_AA';
    default:
      return currentStatus;
  }
}

export function isValidApprovedValidity(permit) {
  if (!permit?.approvedValidityStart || !permit?.approvedValidityEnd) return false;
  const start = new Date(permit.approvedValidityStart);
  const end = new Date(permit.approvedValidityEnd);
  return !Number.isNaN(start.getTime())
    && !Number.isNaN(end.getTime())
    && end.getTime() > start.getTime();
}

export function isWithinApprovedValidity(permit, at = new Date()) {
  if (!isValidApprovedValidity(permit)) return false;
  const time = new Date(at).getTime();
  return time >= new Date(permit.approvedValidityStart).getTime()
    && time < new Date(permit.approvedValidityEnd).getTime();
}

export function evaluateLifecycleTiming(permit, at = new Date()) {
  if (!['APPROVED', 'ACTIVE'].includes(permit?.lifecycleStatus)) return null;
  if (!isValidApprovedValidity(permit)) return null;

  const time = new Date(at).getTime();
  const start = new Date(permit.approvedValidityStart).getTime();
  const end = new Date(permit.approvedValidityEnd).getTime();

  if (time >= end) {
    return {
      toStatus: 'EXPIRED',
      reason: 'APPROVED_VALIDITY_ENDED',
    };
  }
  if (permit.lifecycleStatus === 'APPROVED' && time >= start) {
    return {
      toStatus: 'ACTIVE',
      reason: 'APPROVED_VALIDITY_STARTED',
    };
  }
  return null;
}

export function completionEligibility(permit, actor, at = new Date()) {
  if (actor?.role !== 'PTWC') {
    return { eligible: false, reason: 'PTWC_CONFIRMATION_REQUIRED' };
  }
  if (permit.userId !== actor.id && permit.ptwcAssignedBy !== actor.id) {
    return { eligible: false, reason: 'PERMIT_ACCESS_DENIED' };
  }
  if (permit.lifecycleStatus !== 'ACTIVE') {
    return { eligible: false, reason: 'PERMIT_NOT_ACTIVE' };
  }
  if (!isWithinApprovedValidity(permit, at)) {
    return { eligible: false, reason: 'OUTSIDE_APPROVED_VALIDITY' };
  }
  if (permit.progressPercentage !== 100 || permit.workProgressStatus !== 'COMPLETED') {
    return { eligible: false, reason: 'COMPLETED_PROGRESS_REQUIRED' };
  }
  if (permit.workProgress !== 'Completed') {
    return { eligible: false, reason: 'WORK_PROGRESS_LABEL_REQUIRED' };
  }
  return { eligible: true, reason: null };
}

export function isRecoverableCompletion(permit) {
  if (permit?.lifecycleStatus !== 'ACTIVE') return false;
  if (!permit.completionConfirmedAt || !permit.completionConfirmedBy) return false;
  if (!permit.completionConfirmer || permit.completionConfirmer.role !== 'PTWC') return false;
  if (!isWithinApprovedValidity(permit, permit.completionConfirmedAt)) return false;
  if (permit.progressPercentage !== 100 || permit.workProgressStatus !== 'COMPLETED') return false;
  if (permit.workProgress !== 'Completed') return false;
  return permit.userId === permit.completionConfirmedBy
    || permit.ptwcAssignedBy === permit.completionConfirmedBy;
}
