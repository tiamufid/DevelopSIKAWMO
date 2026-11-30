import { resolveOperationalShift } from './operationalShift';

export const LIFECYCLE_LABELS = {
  DRAFT: 'Draft',
  PENDING_APPROVAL: 'Pending Approval',
  APPROVED: 'Fully Approved',
  ACTIVE: 'Active',
  REJECTED: 'Rejected',
  CLOSED: 'Closed',
  EXPIRED: 'Expired',
  CANCELLED: 'Cancelled',
};

export const OPERATIONAL_LABELS = {
  NOT_OPENED: 'Not Opened',
  NOT_APPLICABLE: 'Not Applicable',
  AWAITING_OPENING: 'Awaiting Opening',
  OPEN: 'Open',
  TEMPORARILY_CLOSED: 'Temporarily Closed',
  AWAITING_REISSUANCE: 'Awaiting Re-Issuance',
  CLOSED: 'Closed',
};

export const WORK_SHIFT_LABELS = {
  DAY: 'Day (06:00–18:00 WIB)',
  NIGHT: 'Night (18:00–06:00 WIB)',
};

const WIB_DATE = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Jakarta',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const WIB_TIME = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Jakarta',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

export function displayLabel(labels, value, fallback = 'Verification Required') {
  return labels[value] || value || fallback;
}

export function formatCumulativeProgress(value) {
  return value == null ? 'Not Verified' : `${value}%`;
}

export function workProgressLabel(permit) {
  const percentage = permit.progressPercentage;
  if (percentage == null) return 'Not Verified';
  if (permit.lifecycleStatus === 'EXPIRED') return 'Incomplete';
  if (percentage === 100) {
    return permit.lifecycleStatus === 'CLOSED' && permit.completionConfirmedAt && permit.completionConfirmedBy
      ? 'Completed' : 'Not Verified';
  }
  if (permit.lifecycleVerificationRequired) return 'Not Verified';
  if (permit.workProgressStatus === 'IN_PROGRESS'
      || ['OPEN', 'TEMPORARILY_CLOSED', 'AWAITING_REISSUANCE'].includes(permit.shiftOperationalStatus)) return 'In Progress';
  return percentage === 0 ? 'New Permit' : 'Not Verified';
}

export function averageCumulativeProgress(permits) {
  const recorded = permits.filter((permit) => permit.progressPercentage != null);
  if (!recorded.length) return null;
  return Math.round(recorded.reduce((sum, permit) => sum + permit.progressPercentage, 0) / recorded.length);
}

export function formatWibDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return WIB_DATE.format(date);
}

export function formatWibDateTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return `${WIB_DATE.format(date)} ${WIB_TIME.format(date)} WIB`;
}

export function getWibClock(value = new Date()) {
  const date = new Date(value);
  const shift = resolveOperationalShift(date);
  return {
    date,
    shiftDate: shift.shiftDate,
    time: WIB_TIME.format(date),
    shiftType: shift.shiftType,
    scheduledStart: formatWibDateTime(shift.scheduledStart),
    scheduledEnd: formatWibDateTime(shift.scheduledEnd),
  };
}
