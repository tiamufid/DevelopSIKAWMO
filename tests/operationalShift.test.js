import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  getShiftWindow,
  isShiftEnabled,
  isWithinShift,
  nextShiftWindow,
  resolveOperationalShift,
  shiftDateString,
  shiftDateValue,
} from '../lib/operationalShift.js';
import { assertPermitWorkShift, resolvePermitWorkShift } from '../lib/permitWorkShift.js';
import { durationText, requiredPtwDocumentKeys, workScheduleWibDate, workScheduleWibInput } from '../lib/ptwForm.js';

const wib = (value) => new Date(`${value}:00+07:00`);

test('Breaking Containment requires SWC and work procedures while ICC remains conditional', () => {
  assert.deepEqual([...requiredPtwDocumentKeys('COLD_WORK_BREAKING')], ['ra', 'jsa', 'workProcedure', 'swc']);
  assert.equal(requiredPtwDocumentKeys('HOT_WORK_FLAME').has('icc'), true);
  assert.equal(requiredPtwDocumentKeys('HOT_WORK_SPARK', ['live_electrical']).has('icc'), true);
  assert.equal(requiredPtwDocumentKeys('COLD_WORK').has('icc'), false);
});

test('manual WIB schedule preserves exact times across midnight and calculates duration', () => {
  const start = workScheduleWibDate('2026-11-29T21:15');
  const end = workScheduleWibDate('2026-11-30T01:45');
  assert.equal(start.toISOString(), '2026-11-29T14:15:00.000Z');
  assert.equal(workScheduleWibInput(end.toISOString()), '2026-11-30T01:45:00');
  assert.equal(durationText(start, end), '4 jam 30 menit');
});

test('day and night shift windows use Asia/Jakarta operational dates', () => {
  const day = getShiftWindow('DAY', '2026-11-29');
  assert.equal(day.scheduledStart.toISOString(), '2026-11-28T23:00:00.000Z');
  assert.equal(day.scheduledEnd.toISOString(), '2026-11-29T11:00:00.000Z');

  const night = getShiftWindow('NIGHT', '2026-11-29');
  assert.equal(night.scheduledStart.toISOString(), '2026-11-29T11:00:00.000Z');
  assert.equal(night.scheduledEnd.toISOString(), '2026-11-29T23:00:00.000Z');
});

test('shift boundaries are half-open and midnight does not start a duplicate shift', () => {
  const day = getShiftWindow('DAY', '2026-11-29');
  assert.equal(isWithinShift(day, wib('2026-11-29T05:59')), false);
  assert.equal(isWithinShift(day, wib('2026-11-29T06:00')), true);
  assert.equal(isWithinShift(day, wib('2026-11-29T17:59')), true);
  assert.equal(isWithinShift(day, wib('2026-11-29T18:00')), false);

  const night = resolveOperationalShift(wib('2026-11-30T00:00'));
  assert.equal(night.shiftType, 'NIGHT');
  assert.equal(night.shiftDate, '2026-11-29');
  assert.equal(isWithinShift(night, wib('2026-11-30T05:59')), true);
  assert.equal(isWithinShift(night, wib('2026-11-30T06:00')), false);
  assert.equal(resolveOperationalShift(wib('2026-11-30T06:00')).shiftType, 'DAY');
});

test('next same-type shifts advance by one operational day', () => {
  const nextDay = nextShiftWindow('DAY', '2026-11-29', wib('2026-11-29T18:00'));
  assert.equal(nextDay.shiftDate, '2026-11-30');
  const nextNight = nextShiftWindow('NIGHT', '2026-11-29', wib('2026-11-30T06:00'));
  assert.equal(nextNight.shiftDate, '2026-11-30');
});

test('disabled shifts require policy enablement and dates are validated', () => {
  assert.equal(isShiftEnabled({ dayShiftEnabled: false, nightShiftEnabled: false }, 'DAY'), false);
  assert.equal(isShiftEnabled({ dayShiftEnabled: true, nightShiftEnabled: false }, 'DAY'), true);
  assert.equal(isShiftEnabled({ dayShiftEnabled: true, nightShiftEnabled: false }, 'NIGHT'), false);
  assert.equal(shiftDateString(wib('2026-11-30T00:30')), '2026-11-30');
  assert.equal(shiftDateValue('2026-11-29').toISOString(), '2026-11-29T00:00:00.000Z');
  assert.throws(() => shiftDateValue('2026-02-31'), /Invalid operational shift date/);
});

test('permit work shift follows company policy without blocking legacy disabled configuration', () => {
  const disabled = { dayShiftEnabled: false, nightShiftEnabled: false };
  const dayOnly = { dayShiftEnabled: true, nightShiftEnabled: false };
  assert.equal(resolvePermitWorkShift(null, disabled, { required: true }), null);
  assert.throws(() => resolvePermitWorkShift(null, dayOnly, { required: true }), /wajib dipilih/);
  assert.throws(() => resolvePermitWorkShift('NIGHT', dayOnly), /belum diaktifkan/);
  assert.equal(resolvePermitWorkShift('DAY', dayOnly, { required: true }), 'DAY');
  assert.throws(() => assertPermitWorkShift({ workShift: null }, dayOnly), /wajib dipilih/);
  assert.throws(() => assertPermitWorkShift({ workShift: null }, disabled), /wajib dipilih/);
});
