import { isShiftEnabled } from './operationalShift.js';

export function hasEnabledWorkShift(configuration) {
  return isShiftEnabled(configuration, 'DAY') || isShiftEnabled(configuration, 'NIGHT');
}

export function resolvePermitWorkShift(value, configuration, { fallback = null, required = false } = {}) {
  const requested = value == null || value === '' ? fallback : value;
  if (requested != null && !['DAY', 'NIGHT'].includes(requested)) {
    throw new Error('Work shift harus DAY atau NIGHT.');
  }
  if (requested && !isShiftEnabled(configuration, requested)) {
    throw new Error('Work shift tersebut belum diaktifkan oleh kebijakan perusahaan.');
  }
  if (required && hasEnabledWorkShift(configuration) && !requested) {
    throw new Error('Work shift wajib dipilih.');
  }
  return requested || null;
}

export function assertPermitWorkShift(permit, configuration) {
  if (!hasEnabledWorkShift(configuration)) return;
  if (!permit.workShift || !isShiftEnabled(configuration, permit.workShift)) {
    throw new Error('Work shift yang aktif dan diizinkan kebijakan perusahaan wajib dipilih sebelum submit.');
  }
}
