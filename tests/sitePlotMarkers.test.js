import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getPlotStatus, getPlotWorkType, groupPlotPoints, PLOT_STATUSES } from '../lib/sitePlotMarkers.js';

test('work type uses the existing permit categories and identifies unknown data', () => {
  assert.equal(getPlotWorkType('HOT_WORK_FLAME'), 'HW');
  assert.equal(getPlotWorkType('HOT_WORK_SPARK'), 'CW');
  assert.equal(getPlotWorkType('COLD_WORK'), 'GW');
  assert.equal(getPlotWorkType('COLD_WORK_BREAKING'), 'BC');
  assert.equal(getPlotWorkType('HOT_WORK'), 'CW');
  assert.equal(getPlotWorkType(null), 'UNKNOWN');
});

test('operational shapes distinguish verification, legacy, and closed records from Open', () => {
  const shapes = ['OPEN', 'TEMPORARILY_CLOSED', 'AWAITING_OPENING', 'AWAITING_REISSUANCE',
    'NOT_APPLICABLE', 'NOT_OPENED', 'CLOSED'].map((shiftOperationalStatus) =>
    PLOT_STATUSES[getPlotStatus({ shiftOperationalStatus })].shape);
  assert.deepEqual(shapes, ['circle', 'square', 'triangle', 'triangle', 'diamond', 'hexagon', 'cross']);
  assert.equal(getPlotStatus({ shiftOperationalStatus: 'OPEN', lifecycleVerificationRequired: true }), 'VERIFICATION_REQUIRED');
  assert.equal(getPlotStatus({ shiftOperationalStatus: null }), 'VERIFICATION_REQUIRED');
});

test('only identical coordinates group together without dropping permits or changing coordinates', () => {
  const first = { id: 1, x: 25, y: 30 };
  const second = { id: 2, x: '25.0', y: '30' };
  const nearby = { id: 3, x: 25.001, y: 30 };
  assert.deepEqual(groupPlotPoints([first, second, nearby]), [
    { key: '25,30', x: 25, y: 30, points: [first, second] },
    { key: '25.001,30', x: 25.001, y: 30, points: [nearby] },
  ]);
  assert.equal(second.x, '25.0');
});
