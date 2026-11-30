import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { PrismaClient } from '@prisma/client';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { correctPermitProgress, recordPermitProgress } from '../lib/permitProgressService.js';
import {
  OperationalError,
  closeCurrentShift,
  openPermit,
  runOperationalScheduler,
  runPermitScheduler,
  setOperationalConfiguration,
  verifyLegacyPermit,
} from '../lib/operationalShiftService.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migrationRoot = path.join(root, 'prisma', 'migrations');
const migrations = (await readdir(migrationRoot, { withFileTypes: true }))
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();

let db;
let server;
let prisma;
let users;
let sequence = 0;
const wib = (value) => new Date(`${value}:00+07:00`);

async function makeActive(overrides = {}) {
  sequence += 1;
  return prisma.permitPlanning.create({
    data: {
      permitNumber: `PH4-${sequence}`,
      workDescription: `Phase 4 test permit ${sequence}`,
      workLocation: 'ORF',
      areaName: 'ORF',
      startDate: wib('2026-11-29T05:00'),
      endDate: wib('2026-12-02T06:00'),
      userId: users.PTWC.id,
      status: 'ACTIVE',
      lifecycleStatus: 'ACTIVE',
      shiftOperationalStatus: 'NOT_OPENED',
      workProgress: 'New Permit',
      workProgressStatus: 'NEW_PERMIT',
      progressPercentage: 0,
      workShift: 'DAY',
      approvedValidityStart: wib('2026-11-29T05:00'),
      approvedValidityEnd: wib('2026-12-02T06:00'),
      activatedAt: wib('2026-11-29T05:00'),
      ...overrides,
    },
  });
}

before(async () => {
  db = await PGlite.create();
  for (const migration of migrations) {
    const sql = await readFile(path.join(migrationRoot, migration, 'migration.sql'), 'utf8');
    await db.exec(sql);
  }
  server = new PGLiteSocketServer({ db, host: '127.0.0.1', port: 55434, maxConnections: 4 });
  await server.start();
  prisma = new PrismaClient({
    datasources: { db: { url: `postgresql://postgres:postgres@${server.getServerConn()}/postgres?connection_limit=1` } },
  });
  const created = {};
  for (const role of ['ADMIN', 'PTWC', 'PA', 'AA', 'SC']) {
    created[role] = await prisma.user.create({
      data: { name: `Phase 4 ${role}`, email: `phase4-${role.toLowerCase()}@example.test`, password: 'isolated-test-only', role },
    });
  }
  users = { ...created, PTWC2: await prisma.user.create({
    data: { name: 'Phase 4 PTWC 2', email: 'phase4-ptwc2@example.test', password: 'isolated-test-only', role: 'PTWC' },
  }) };
});

after(async () => {
  if (prisma) await prisma.$disconnect();
  if (server) await server.stop();
  if (db) await db.close();
});

test('Admin can enable both shifts without a reference and retains historical references in audit', async () => {
  const initial = await prisma.operationalConfiguration.findUnique({ where: { id: 1 } });
  assert.equal(initial.dayShiftEnabled, false);
  assert.equal(initial.nightShiftEnabled, false);
  const enabled = await setOperationalConfiguration(prisma, {
    actorId: users.ADMIN.id, dayShiftEnabled: true, nightShiftEnabled: true, reminderLeadMinutes: 60,
  });
  assert.equal(enabled.dayShiftEnabled, true);
  assert.equal(enabled.nightShiftEnabled, true);
  assert.equal(enabled.policyReference, null);
  await setOperationalConfiguration(prisma, {
    actorId: users.ADMIN.id,
    dayShiftEnabled: true,
    nightShiftEnabled: true,
    reminderLeadMinutes: 60,
    policyReference: 'Isolated test policy only',
  });
  await setOperationalConfiguration(prisma, {
    actorId: users.ADMIN.id, dayShiftEnabled: true, nightShiftEnabled: true, reminderLeadMinutes: 55,
  });
  const audit = await prisma.operationalConfigurationAudit.findFirst({ orderBy: { id: 'desc' } });
  assert.equal(audit.actorId, users.ADMIN.id);
  assert.equal(audit.previous.reminderLeadMinutes, 60);
  assert.equal(audit.updated.reminderLeadMinutes, 55);
  assert.equal(audit.updated.policyReference, 'Isolated test policy only');
  assert.ok(audit.changedAt instanceof Date);
});

test('activation, formal opening, duplicate prevention, manual closure, and same-shift reopening', async () => {
  const permit = await makeActive();
  await runOperationalScheduler(prisma, { at: wib('2026-11-29T06:00') });
  let current = await prisma.permitPlanning.findUnique({ where: { id: permit.id } });
  assert.equal(current.shiftOperationalStatus, 'AWAITING_OPENING');
  assert.equal(current.currentOperationalSessionId, null);
  assert.equal(await prisma.notification.count({ where: { permitId: permit.id, type: 'INITIAL_OPENING_REQUIRED' } }), 1);

  await assert.rejects(
    openPermit(prisma, { permitId: permit.id, actor: users.PTWC2, at: wib('2026-11-29T07:00'), formalPtwRequirementsConfirmed: true }),
    (error) => error instanceof OperationalError && error.status === 403
  );
  await assert.rejects(
    openPermit(prisma, { permitId: permit.id, actor: users.PTWC, at: wib('2026-11-29T07:00'), formalPtwRequirementsConfirmed: false }),
    (error) => error instanceof OperationalError && error.status === 400
  );
  await assert.rejects(
    openPermit(prisma, { permitId: permit.id, actor: users.PTWC, at: wib('2026-11-29T19:00'), formalPtwRequirementsConfirmed: true }),
    (error) => error instanceof OperationalError && error.status === 409
  );

  await openPermit(prisma, { permitId: permit.id, actor: users.PTWC, at: wib('2026-11-29T07:00'), formalPtwRequirementsConfirmed: true });
  current = await prisma.permitPlanning.findUnique({ where: { id: permit.id } });
  assert.equal(current.shiftOperationalStatus, 'OPEN');
  assert.ok(current.currentOperationalSessionId);
  await assert.rejects(
    openPermit(prisma, { permitId: permit.id, actor: users.PTWC, at: wib('2026-11-29T08:00'), formalPtwRequirementsConfirmed: true }),
    (error) => error instanceof OperationalError && error.status === 409
  );

  await assert.rejects(closeCurrentShift(prisma, { permitId: permit.id, actor: users.PTWC, at: wib('2026-11-29T09:00'), remarks: '' }));
  await closeCurrentShift(prisma, { permitId: permit.id, actor: users.PTWC, at: wib('2026-11-29T09:00'), remarks: 'Pause for toolbox review' });
  await openPermit(prisma, { permitId: permit.id, actor: users.PTWC, at: wib('2026-11-29T10:00'), formalPtwRequirementsConfirmed: true });
  current = await prisma.permitPlanning.findUnique({ where: { id: permit.id } });
  const shift = await prisma.operationalShift.findUnique({ where: { id: current.currentOperationalShiftId } });
  const sessions = await prisma.operationalSession.findMany({ where: { operationalShiftId: shift.id }, orderBy: { segmentNumber: 'asc' } });
  assert.equal(shift.openedBy, users.PTWC.id);
  assert.equal(await prisma.operationalShift.count({ where: { permitId: permit.id } }), 1);
  assert.deepEqual(sessions.map((session) => session.segmentNumber), [1, 2]);
  assert.ok(sessions[0].closedAt);
  assert.equal(sessions[1].closedAt, null);

  const beforeClosure = await prisma.permitPlanning.findUnique({ where: { id: permit.id } });
  assert.equal(beforeClosure.currentOperationalShiftId, shift.id);
  const closure = await runOperationalScheduler(prisma, { at: wib('2026-11-29T18:01') });
  current = await prisma.permitPlanning.findUnique({ where: { id: permit.id } });
  assert.equal(current.shiftOperationalStatus, 'TEMPORARILY_CLOSED', JSON.stringify(closure.openShifts));
  assert.equal(current.currentOperationalSessionId, null);
  const closedSession = await prisma.operationalSession.findUnique({ where: { id: sessions[1].id } });
  assert.equal(closedSession.closureMethod, 'AUTOMATIC_SHIFT_END');
  assert.equal(closedSession.closedAt.getTime(), wib('2026-11-29T18:00').getTime());

  await runOperationalScheduler(prisma, { at: wib('2026-11-30T06:00') });
  current = await prisma.permitPlanning.findUnique({ where: { id: permit.id } });
  assert.equal(current.shiftOperationalStatus, 'AWAITING_REISSUANCE');
  await openPermit(prisma, { permitId: permit.id, actor: users.PTWC, at: wib('2026-11-30T07:00'), formalPtwRequirementsConfirmed: true });
  current = await prisma.permitPlanning.findUnique({ where: { id: permit.id } });
  assert.equal(current.shiftOperationalStatus, 'OPEN');
  assert.equal(await prisma.operationalShift.count({ where: { permitId: permit.id } }), 2);
  const history = await prisma.permitStatusHistory.findMany({ where: { permitId: permit.id, category: 'SHIFT_OPERATIONAL' } });
  assert.ok(history.some((entry) => entry.action === 'SAME_SHIFT_REOPENING'));
  assert.ok(history.some((entry) => entry.action === 'REISSUANCE'));
});

test('night shift remains one record across midnight and automatic closure runs at 06:00 WIB', async () => {
  const permit = await makeActive({ workShift: 'NIGHT' });
  await runOperationalScheduler(prisma, { at: wib('2026-11-29T18:00') });
  await openPermit(prisma, { permitId: permit.id, actor: users.PTWC, at: wib('2026-11-29T18:05'), formalPtwRequirementsConfirmed: true });
  await runOperationalScheduler(prisma, { at: wib('2026-11-30T00:00') });
  let current = await prisma.permitPlanning.findUnique({ where: { id: permit.id } });
  assert.equal(current.shiftOperationalStatus, 'OPEN');
  assert.equal(await prisma.operationalShift.count({ where: { permitId: permit.id } }), 1);
  const closure = await runOperationalScheduler(prisma, { at: wib('2026-11-30T06:03') });
  current = await prisma.permitPlanning.findUnique({ where: { id: permit.id } });
  assert.equal(current.shiftOperationalStatus, 'TEMPORARILY_CLOSED', JSON.stringify(closure.openShifts));
  assert.equal(await prisma.operationalSession.count({ where: { shift: { permitId: permit.id } } }), 1);
  const session = await prisma.operationalSession.findFirst({ where: { shift: { permitId: permit.id } } });
  assert.equal(session.closedAt.getTime(), wib('2026-11-30T06:00').getTime());
});

test('scheduler is idempotent and lifecycle expiration permanently closes the open session', async () => {
  const permit = await makeActive({ approvedValidityEnd: wib('2026-11-29T12:00'), endDate: wib('2026-11-29T12:00') });
  await runOperationalScheduler(prisma, { at: wib('2026-11-29T06:00') });
  await openPermit(prisma, { permitId: permit.id, actor: users.PTWC, at: wib('2026-11-29T07:00'), formalPtwRequirementsConfirmed: true });
  const sessionId = (await prisma.permitPlanning.findUnique({ where: { id: permit.id } })).currentOperationalSessionId;
  const first = await runPermitScheduler(prisma, { at: wib('2026-11-29T18:03') });
  const second = await runPermitScheduler(prisma, { at: wib('2026-11-29T18:03') });
  assert.ok(first.lifecycle.expired >= 1);
  assert.equal(second.lifecycle.expired, 0);
  const current = await prisma.permitPlanning.findUnique({ where: { id: permit.id } });
  assert.equal(current.lifecycleStatus, 'EXPIRED');
  assert.equal(current.shiftOperationalStatus, 'CLOSED');
  assert.equal(current.workProgressStatus, 'INCOMPLETE');
  assert.equal(current.progressPercentage, 0);
  assert.equal(current.currentOperationalSessionId, null);
  const session = await prisma.operationalSession.findUnique({ where: { id: sessionId } });
  assert.equal(session.closureMethod, 'EXPIRATION');
  assert.equal(session.closedAt.getTime(), wib('2026-11-29T12:00').getTime());
  assert.equal(await prisma.notification.count({ where: { permitId: permit.id, type: 'PERMIT_EXPIRED' } }), 1);
});

test('scheduler recovers a missed shift ending before a later expiration', async () => {
  const expiry = wib('2026-11-29T20:00');
  const permit = await makeActive({ approvedValidityEnd: expiry, endDate: expiry });
  await runOperationalScheduler(prisma, { at: wib('2026-11-29T06:00') });
  const opened = await openPermit(prisma, { permitId: permit.id, actor: users.PTWC, at: wib('2026-11-29T07:00'), formalPtwRequirementsConfirmed: true });
  await runPermitScheduler(prisma, { at: wib('2026-11-29T21:00') });
  const session = await prisma.operationalSession.findUnique({ where: { id: opened.currentOperationalSessionId } });
  const shift = await prisma.operationalShift.findUnique({ where: { id: opened.currentOperationalShiftId } });
  const current = await prisma.permitPlanning.findUnique({ where: { id: permit.id } });
  assert.equal(session.closureMethod, 'AUTOMATIC_SHIFT_END');
  assert.equal(session.closedAt.getTime(), wib('2026-11-29T18:00').getTime());
  assert.equal(shift.closedAt.getTime(), session.closedAt.getTime());
  assert.equal(current.lifecycleStatus, 'EXPIRED');
  assert.equal(current.expiredAt.getTime(), expiry.getTime());
});

test('cumulative progress preserves history and confirmed 100 percent closes everything atomically', async () => {
  const permit = await makeActive();
  await runOperationalScheduler(prisma, { at: wib('2026-11-29T06:00') });
  await openPermit(prisma, { permitId: permit.id, actor: users.PTWC, at: wib('2026-11-29T07:00'), formalPtwRequirementsConfirmed: true });
  const first = await recordPermitProgress(prisma, {
    permitId: permit.id,
    actor: users.PTWC,
    percentage: 40,
    remarks: 'Initial work segment completed',
    at: wib('2026-11-29T08:00'),
  });
  assert.equal(first.permit.workProgressStatus, 'IN_PROGRESS');
  assert.equal(first.compliance.status, 'ON_TIME');
  await recordPermitProgress(prisma, {
    permitId: permit.id,
    actor: users.PTWC,
    percentage: 40,
    remarks: 'No change; waiting for material',
    at: wib('2026-11-29T09:00'),
  });
  await assert.rejects(
    recordPermitProgress(prisma, { permitId: permit.id, actor: users.PTWC, percentage: 35, remarks: 'Invalid decrease', at: wib('2026-11-29T09:30') }),
    (error) => error.message.includes('Admin correction')
  );
  await closeCurrentShift(prisma, { permitId: permit.id, actor: users.PTWC, at: wib('2026-11-29T10:00'), remarks: 'End of work for this shift' });
  await runOperationalScheduler(prisma, { at: wib('2026-11-30T06:00') });
  const awaiting = await prisma.permitPlanning.findUnique({ where: { id: permit.id } });
  assert.equal(awaiting.shiftOperationalStatus, 'AWAITING_REISSUANCE');
  const reopened = await openPermit(prisma, { permitId: permit.id, actor: users.PTWC, at: wib('2026-11-30T07:00'), formalPtwRequirementsConfirmed: true });
  assert.equal(reopened.progressPercentage, 40);
  const sessionId = reopened.currentOperationalSessionId;
  const progress = {
    permitId: permit.id,
    actor: users.PTWC,
    remarks: 'Work verified in current shift',
    at: wib('2026-11-30T08:00'),
  };
  await recordPermitProgress(prisma, { ...progress, percentage: 75 });
  await assert.rejects(recordPermitProgress(prisma, { ...progress, percentage: 100 }), { status: 400 });
  const beforeConfirmation = await prisma.permitPlanning.findUnique({ where: { id: permit.id } });
  assert.equal(beforeConfirmation.progressPercentage, 75);
  assert.equal(beforeConfirmation.lifecycleStatus, 'ACTIVE');
  const completed = await recordPermitProgress(prisma, { ...progress, percentage: 100, confirmCompletion: true });
  assert.equal(completed.permit.lifecycleStatus, 'CLOSED');
  await assert.rejects(recordPermitProgress(prisma, { ...progress, percentage: 100, confirmCompletion: true }), { status: 409 });
  await assert.rejects(openPermit(prisma, { permitId: permit.id, actor: users.PTWC, at: progress.at, formalPtwRequirementsConfirmed: true }), { status: 409 });
  const current = await prisma.permitPlanning.findUnique({ where: { id: permit.id } });
  assert.equal(current.lifecycleStatus, 'CLOSED');
  assert.equal(current.shiftOperationalStatus, 'CLOSED');
  assert.equal(current.progressPercentage, 100);
  assert.equal(current.currentOperationalSessionId, null);
  const session = await prisma.operationalSession.findUnique({ where: { id: sessionId } });
  assert.equal(session.closureMethod, 'PERMANENT_COMPLETION');
  assert.equal(session.closingProgress, 100);
  assert.equal(current.completionConfirmedBy, users.PTWC.id);
  assert.equal(current.completionConfirmedAt.getTime(), progress.at.getTime());
  assert.equal(await prisma.progressUpdate.count({ where: { permitId: permit.id } }), 4);
});

test('Admin downward correction retains the original update and separate audit', async () => {
  const permit = await makeActive();
  await runOperationalScheduler(prisma, { at: wib('2026-11-29T06:00') });
  await openPermit(prisma, { permitId: permit.id, actor: users.PTWC, at: wib('2026-11-29T07:00'), formalPtwRequirementsConfirmed: true });
  const original = await recordPermitProgress(prisma, {
    permitId: permit.id,
    actor: users.PTWC,
    percentage: 60,
    remarks: 'Reported progress',
    at: wib('2026-11-29T08:00'),
  });
  await assert.rejects(
    correctPermitProgress(prisma, { permitId: permit.id, actor: users.PTWC, percentage: 50, correctionOfId: original.update.id, reason: 'Not authorized' }),
    (error) => error.message.includes('Admin authorization')
  );
  const correction = await correctPermitProgress(prisma, {
    permitId: permit.id,
    actor: users.ADMIN,
    percentage: 50,
    correctionOfId: original.update.id,
    reason: 'Verified measurement correction',
    at: wib('2026-11-29T09:00'),
  });
  assert.equal(correction.permit.progressPercentage, 50);
  assert.equal(correction.update.isCorrection, true);
  assert.equal((await prisma.progressUpdate.findUnique({ where: { id: original.update.id } })).newPercentage, 60);
  const audit = await prisma.permitStatusHistory.findFirst({ where: { permitId: permit.id, action: 'ADMIN_PROGRESS_CORRECTION' } });
  assert.equal(audit.previousProgress, 60);
  assert.equal(audit.newProgress, 50);
  assert.equal(audit.actorId, users.ADMIN.id);
});

test('missed compliance remains recorded and closed shifts reject standard updates', async () => {
  const permit = await makeActive();
  await runOperationalScheduler(prisma, { at: wib('2026-11-29T06:00') });
  await openPermit(prisma, { permitId: permit.id, actor: users.PTWC, at: wib('2026-11-29T07:00'), formalPtwRequirementsConfirmed: true });
  const opened = await prisma.permitPlanning.findUnique({ where: { id: permit.id } });
  const reminder = await runOperationalScheduler(prisma, { at: wib('2026-11-29T17:05') });
  assert.ok(reminder.compliance.reminders >= 1);
  await runOperationalScheduler(prisma, { at: wib('2026-11-29T18:00') });
  const beforeLate = await prisma.progressCompliance.findUnique({ where: { operationalShiftId: opened.currentOperationalShiftId } });
  assert.equal(beforeLate.status, 'MISSED');
  await assert.rejects(recordPermitProgress(prisma, {
    permitId: permit.id,
    actor: users.PTWC,
    percentage: 30,
    remarks: 'Late report for completed shift',
    operationalShiftId: opened.currentOperationalShiftId,
    at: wib('2026-11-29T18:30'),
  }), { status: 409 });
  assert.equal(await prisma.progressUpdate.count({ where: { permitId: permit.id } }), 0);
  assert.equal(await prisma.notification.count({ where: { permitId: permit.id, type: 'MISSING_PROGRESS_UPDATE' } }), 1);
});

test('verified legacy progress preserves evidence without inventing a historic session or completion', async () => {
  const approvedStart = wib('2026-11-29T05:00');
  const permit = await makeActive({
    workShift: null,
    progressPercentage: null,
    lifecycleVerificationRequired: true,
    workProgress: 'In Progress',
    workProgressStatus: 'IN_PROGRESS',
    aaApprovedBy: users.AA.id,
    aaApprovedAt: approvedStart,
    scApprovedBy: users.SC.id,
    scApprovedAt: approvedStart,
  });
  const review = {
    permitId: permit.id, actor: users.ADMIN, at: wib('2026-11-29T07:00'),
    workShift: 'DAY', progressPercentage: 55,
    documentReference: 'Signed shift log 19', remarks: 'Verified documented progress',
  };
  const result = await verifyLegacyPermit(prisma, review);
  assert.equal(result.cleared, false);
  assert.deepEqual(result.blockers, ['HISTORICAL_OPERATIONS_REQUIRE_REVIEW']);
  assert.equal(result.permit.progressPercentage, 55);
  assert.equal(result.permit.lifecycleStatus, 'ACTIVE');
  assert.equal(result.permit.currentOperationalSessionId, null);
  assert.equal(result.permit.completionConfirmedAt, null);
  await assert.rejects(verifyLegacyPermit(prisma, { ...review, progressPercentage: 100 }), { status: 409 });
  await assert.rejects(verifyLegacyPermit(prisma, { ...review, approvedValidityEnd: '2026-11-31T06:00:00+07:00' }), { status: 400 });
  await assert.rejects(verifyLegacyPermit(prisma, { ...review, approvedValidityEnd: '2026-12-03T06:00:00+07:00' }), { status: 409 });
  const audit = await prisma.permitStatusHistory.findFirst({ where: { permitId: permit.id, action: 'LEGACY_VERIFICATION_REVIEWED' } });
  assert.equal(audit.actorId, users.ADMIN.id);
  assert.equal(audit.previousProgress, null);
  assert.equal(audit.newProgress, 55);
  assert.equal(JSON.parse(audit.details).documentReference, review.documentReference);
});

test('responsible PTWC can verify an existing closed session without recreating or reopening it', async () => {
  const permit = await makeActive({
    aaApprovedBy: users.AA.id, aaApprovedAt: wib('2026-11-29T05:00'),
    scApprovedBy: users.SC.id, scApprovedAt: wib('2026-11-29T05:00'),
  });
  await runOperationalScheduler(prisma, { at: wib('2026-11-29T06:00') });
  const opened = await openPermit(prisma, {
    permitId: permit.id, actor: users.PTWC, at: wib('2026-11-29T07:00'), formalPtwRequirementsConfirmed: true,
  });
  await recordPermitProgress(prisma, {
    permitId: permit.id, actor: users.PTWC, at: wib('2026-11-29T08:00'), percentage: 32, remarks: 'Measured progress',
  });
  await closeCurrentShift(prisma, {
    permitId: permit.id, actor: users.PTWC, at: wib('2026-11-29T09:00'), remarks: 'Signed shift handover',
  });
  await prisma.permitPlanning.update({
    where: { id: permit.id }, data: { lifecycleVerificationRequired: true, progressPercentage: null },
  });
  const review = {
    permitId: permit.id, at: wib('2026-11-29T10:00'), progressPercentage: 32,
    documentReference: 'Signed shift log', historicalEvidence: 'Closed session matches register', remarks: 'Reviewed the closed shift',
  };
  await assert.rejects(verifyLegacyPermit(prisma, { ...review, actor: users.PTWC2 }), { status: 403 });
  const result = await verifyLegacyPermit(prisma, { ...review, actor: users.PTWC });
  assert.equal(result.cleared, true);
  assert.equal(result.permit.currentOperationalSessionId, null);
  assert.equal(result.permit.shiftOperationalStatus, 'TEMPORARILY_CLOSED');
  assert.equal(result.permit.progressPercentage, 32);
  assert.equal(await prisma.operationalSession.count({ where: { shift: { permitId: permit.id } } }), 1);
  const audit = await prisma.permitStatusHistory.findFirst({ where: { permitId: permit.id, action: 'LEGACY_VERIFICATION_CLEARED' } });
  assert.equal(JSON.parse(audit.details).verifiedSessionId, opened.currentOperationalSessionId);
});
