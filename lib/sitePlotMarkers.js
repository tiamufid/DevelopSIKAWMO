export const ORF_FACILITIES = ['PRC', 'UTL', 'OY', 'BLD', 'NBL', 'CCR', 'WS', 'GMS'];

export const PLOT_WORK_TYPES = {
  HW: { label: 'Hot Work', color: '#EF4444' },
  CW: { label: 'Critical Work', color: '#F59E0B' },
  GW: { label: 'General Work', color: '#3B82F6' },
  BC: { label: 'Breaking Containment', color: '#1F2937' },
  UNKNOWN: { label: 'Work Type Unknown', color: '#6B7280' },
};

const WORK_TYPE_CODES = new Map([
  ['HOT_WORK_FLAME', 'HW'], ['HOT_WORK_SPARK', 'CW'],
  ['COLD_WORK', 'GW'], ['COLD_WORK_BREAKING', 'BC'],
  ['HOT_WORK', 'CW'], ['ELECTRICAL', 'GW'], ['MECHANICAL', 'GW'],
  ['EXCAVATION', 'BC'], ['CONFINED_SPACE', 'CW'],
  ['HEIGHT_WORK', 'BC'], ['MAINTENANCE', 'GW'],
]);

export const PLOT_STATUSES = {
  OPEN: { label: 'Open', shape: 'circle' },
  TEMPORARILY_CLOSED: { label: 'Temporarily Closed', shape: 'square' },
  AWAITING_OPENING: { label: 'Awaiting Opening', shape: 'triangle' },
  AWAITING_REISSUANCE: { label: 'Awaiting Re-Issuance', shape: 'triangle' },
  VERIFICATION_REQUIRED: { label: 'Verification Required', shape: 'diamond' },
  NOT_APPLICABLE: { label: 'Not Applicable', shape: 'diamond' },
  NOT_OPENED: { label: 'Not Opened (Legacy)', shape: 'hexagon' },
  CLOSED: { label: 'Closed', shape: 'cross' },
};

export function getPlotWorkType(workType) {
  return WORK_TYPE_CODES.get(workType) ?? 'UNKNOWN';
}

export function getPlotStatus(permit) {
  const status = permit.shiftOperationalStatus;
  return !permit.lifecycleVerificationRequired && Object.hasOwn(PLOT_STATUSES, status)
    ? status
    : 'VERIFICATION_REQUIRED';
}

export function groupPlotPoints(points) {
  const groups = new Map();
  for (const point of points) {
    const key = `${Number(point.x)},${Number(point.y)}`;
    if (!groups.has(key)) groups.set(key, { key, x: point.x, y: point.y, points: [] });
    groups.get(key).points.push(point);
  }
  return [...groups.values()];
}
