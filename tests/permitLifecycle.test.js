import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { PrismaClient } from '@prisma/client';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import {
  LIFECYCLE_TRANSITIONS,
  canTransitionLifecycle,
  completionEligibility,
  evaluateLifecycleTiming,
  isWithinApprovedValidity,
} from '../lib/permitLifecycle.js';
import {
  LifecycleError,
  approvePermit,
  cancelPermit,
  confirmPermitCompletion,
  rejectPermit,
  runLifecycleScheduler,
  submitPermitForApproval,
  submitPermitToPTWC,
  transitionLifecycle,
  updateWorkProgress,
} from '../lib/permitLifecycleService.js';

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

const hour = 60 * 60 * 1000;
const day = 24 * hour;

function atOffset(hours) {
  return new Date(Date.now() + hours * hour);
}

async function makePermit(overrides = {}) {
  sequence += 1;
  return prisma.permitPlanning.create({
    data: {
      permitNumber: `PH3-${sequence}`,
      workDescription: `Phase 3 test permit ${sequence}`,
      workLocation: 'ORF',
      areaName: 'ORF',
      zone: 'UTL',
      startDate: atOffset(-2),
      endDate: atOffset(8),
      userId: users.PA.id,
      status: 'DRAFT',
      lifecycleStatus: 'DRAFT',
      shiftOperationalStatus: 'NOT_OPENED',
      workProgress: 'New Permit',
      workProgressStatus: 'NEW_PERMIT',
      progressPercentage: 0,
      ...overrides,
    },
  });
}

async function makeActive(overrides = {}) {
  return makePermit({
    status: 'ACTIVE',
    lifecycleStatus: 'ACTIVE',
    userId: users.PTWC.id,
    approvedValidityStart: atOffset(-1),
    approvedValidityEnd: atOffset(8),
    activatedAt: atOffset(-1),
    ...overrides,
  });
}

async function makeCompletedActive(overrides = {}) {
  return makeActive({
    workProgress: 'Completed',
    workProgressStatus: 'COMPLETED',
    progressPercentage: 100,
    ...overrides,
  });
}

before(async () => {
  db = await PGlite.create();
  for (const migration of migrations) {
    const sql = await readFile(path.join(migrationRoot, migration, 'migration.sql'), 'utf8');
    await db.exec(sql);
  }

  server = new PGLiteSocketServer({ db, host: '127.0.0.1', port: 55433, maxConnections: 4 });
  await server.start();
  prisma = new PrismaClient({
    datasources: { db: { url: `postgresql://postgres:postgres@${server.getServerConn()}/postgres?connection_limit=1` } },
  });

  const roleNames = ['ADMIN', 'PTWC', 'PA', 'AA', 'SC'];
  const created = {};
  for (const role of roleNames) {
    created[role] = await prisma.user.create({
      data: {
        name: `Phase 3 ${role}`,
        email: `phase3-${role.toLowerCase()}@example.test`,
        password: 'isolated-test-only',
        role,
      },
    });
  }
  users = { ...created, PTWC2: await prisma.user.create({
    data: { name: 'Phase 3 PTWC 2', email: 'phase3-ptwc2@example.test', password: 'isolated-test-only', role: 'PTWC' },
  }) };
});

after(async () => {
  if (prisma) await prisma.$disconnect();
  if (server) await server.stop();
  if (db) await db.close();
});

test('lifecycle matrix and timing boundaries are explicit', () => {
  assert.deepEqual(LIFECYCLE_TRANSITIONS.CLOSED, []);
  assert.deepEqual(LIFECYCLE_TRANSITIONS.EXPIRED, []);
  assert.equal(canTransitionLifecycle('DRAFT', 'PENDING_APPROVAL'), true);
  assert.equal(canTransitionLifecycle('DRAFT', 'ACTIVE'), false);
  assert.equal(canTransitionLifecycle('PENDING_APPROVAL', 'APPROVED'), true);
  assert.equal(canTransitionLifecycle('APPROVED', 'CLOSED'), false);
  assert.equal(canTransitionLifecycle('ACTIVE', 'CLOSED'), true);

  const permit = { lifecycleStatus: 'APPROVED', approvedValidityStart: atOffset(1), approvedValidityEnd: atOffset(2) };
  assert.equal(isWithinApprovedValidity(permit, atOffset(0)), false);
  assert.equal(isWithinApprovedValidity(permit, atOffset(1)), true);
  assert.equal(isWithinApprovedValidity(permit, atOffset(2)), false);
  assert.equal(evaluateLifecycleTiming(permit, atOffset(1)).toStatus, 'ACTIVE');
  assert.equal(evaluateLifecycleTiming(permit, atOffset(2)).toStatus, 'EXPIRED');
  assert.equal(evaluateLifecycleTiming({ ...permit, approvedValidityEnd: null }, atOffset(2)), null);
});

test('AA then SC approval preserves order, copies planned validity, and waits for activation', async () => {
  const startDate = atOffset(24);
  const endDate = atOffset(32);
  const draft = await makePermit({ startDate, endDate, userId: users.PA.id });

  const earlySc = await approvePermit(prisma, { permitId: draft.id, role: 'SC', actorId: users.SC.id });
  assert.equal(earlySc.error, 'INVALID_STATE');

  assert.ok(await submitPermitToPTWC(prisma, { permitId: draft.id, actorId: users.PA.id }));
  const submitted = await submitPermitForApproval(prisma, {
    permitId: draft.id,
    expectedStatus: 'PENDING_PTWC',
    actorId: users.PTWC.id,
    ptwcAssignment: true,
  });
  assert.equal(submitted.lifecycleStatus, 'PENDING_APPROVAL');
  assert.equal(submitted.ptwcAssignedBy, users.PTWC.id);

  const aa = await approvePermit(prisma, { permitId: draft.id, role: 'AA', actorId: users.AA.id, comments: 'AA checked' });
  assert.equal(aa.permit.status, 'PENDING_SC_APPROVAL');
  assert.equal(aa.permit.lifecycleStatus, 'PENDING_APPROVAL');

  const sc = await approvePermit(prisma, { permitId: draft.id, role: 'SC', actorId: users.SC.id, comments: 'SC checked' });
  assert.equal(sc.permit.status, 'FULLY_APPROVED');
  assert.equal(sc.permit.lifecycleStatus, 'APPROVED');
  assert.equal(sc.permit.activatedAt, null);
  assert.equal(sc.permit.startDate.getTime(), startDate.getTime());
  assert.equal(sc.permit.endDate.getTime(), endDate.getTime());
  assert.equal(sc.permit.approvedValidityStart.getTime(), startDate.getTime());
  assert.equal(sc.permit.approvedValidityEnd.getTime(), endDate.getTime());

  const beforeStart = await runLifecycleScheduler(prisma, { at: new Date(startDate.getTime() - 1) });
  assert.equal(beforeStart.activated, 0);
  assert.equal((await prisma.permitPlanning.findUnique({ where: { id: draft.id } })).lifecycleStatus, 'APPROVED');

  const activated = await runLifecycleScheduler(prisma, { at: startDate });
  assert.equal(activated.activated, 1);
  const active = await prisma.permitPlanning.findUnique({ where: { id: draft.id } });
  assert.equal(active.lifecycleStatus, 'ACTIVE');
  assert.equal(active.status, 'ACTIVE');
  assert.equal(active.activatedAt.getTime(), startDate.getTime());

  const history = await prisma.permitStatusHistory.findMany({ where: { permitId: draft.id }, orderBy: { id: 'asc' } });
  assert.deepEqual(history.map((entry) => `${entry.category}:${entry.fromStatus}->${entry.toStatus}`), [
    'APPROVAL:DRAFT->PENDING_PTWC',
    'APPROVAL:PENDING_PTWC->PENDING_AA_APPROVAL',
    'LIFECYCLE:DRAFT->PENDING_APPROVAL',
    'APPROVAL:PENDING_AA_APPROVAL->PENDING_SC_APPROVAL',
    'APPROVAL:PENDING_SC_APPROVAL->FULLY_APPROVED',
    'LIFECYCLE:PENDING_APPROVAL->APPROVED',
    'LIFECYCLE:APPROVED->ACTIVE',
  ]);
  assert.equal(history.at(-1).source, 'SYSTEM');
  assert.equal(history.at(-1).actorId, null);
});

test('scheduler expires overdue permits, skips missing validity, and is idempotent', async () => {
  const expiredDirectly = await makePermit({
    status: 'FULLY_APPROVED',
    lifecycleStatus: 'APPROVED',
    approvedValidityStart: atOffset(-4),
    approvedValidityEnd: atOffset(-1),
  });
  const activeExpired = await makeActive({ approvedValidityStart: atOffset(-4), approvedValidityEnd: atOffset(-1) });
  const missingValidity = await makePermit({ status: 'FULLY_APPROVED', lifecycleStatus: 'APPROVED' });

  const result = await runLifecycleScheduler(prisma, { at: new Date() });
  assert.ok(result.expired >= 2);
  for (const id of [expiredDirectly.id, activeExpired.id]) {
    const permit = await prisma.permitPlanning.findUnique({ where: { id } });
    assert.equal(permit.lifecycleStatus, 'EXPIRED');
    assert.equal(permit.status, 'EXPIRED');
    assert.ok(permit.expiredAt);
  }
  assert.equal((await prisma.permitPlanning.findUnique({ where: { id: missingValidity.id } })).lifecycleStatus, 'APPROVED');

  const historyBefore = await prisma.permitStatusHistory.count({ where: { permitId: expiredDirectly.id } });
  const secondRun = await runLifecycleScheduler(prisma, { at: new Date() });
  assert.equal(secondRun.expired, 0);
  assert.equal(await prisma.permitStatusHistory.count({ where: { permitId: expiredDirectly.id } }), historyBefore);
  await assert.rejects(
    transitionLifecycle(prisma, { permitId: expiredDirectly.id, expectedStatus: 'EXPIRED', toStatus: 'ACTIVE' }),
    LifecycleError
  );
});

test('work progress remains separate and valid PTWC completion closes permanently', async () => {
  const permit = await makeActive();
  const plannedStart = permit.startDate;
  const plannedEnd = permit.endDate;

  const progress = await updateWorkProgress(prisma, {
    permitId: permit.id,
    actorId: users.PTWC.id,
    workProgress: 'In Progress',
    progressPercentage: 40,
  });
  assert.equal(progress.permit.lifecycleStatus, 'ACTIVE');
  assert.equal(progress.permit.workProgressStatus, 'IN_PROGRESS');
  assert.equal(progress.permit.progressPercentage, 40);

  const completed = await updateWorkProgress(prisma, {
    permitId: permit.id,
    actorId: users.PTWC.id,
    workProgress: 'Completed',
  });
  assert.equal(completed.permit.workProgressStatus, 'COMPLETED');
  assert.equal(completed.permit.progressPercentage, 100);
  assert.equal(completed.permit.lifecycleStatus, 'ACTIVE');
  assert.equal(completed.permit.completionConfirmedAt, null);

  const closed = await confirmPermitCompletion(prisma, { permitId: permit.id, actor: users.PTWC });
  assert.equal(closed.conflict, false);
  assert.equal(closed.permit.lifecycleStatus, 'CLOSED');
  assert.equal(closed.permit.status, 'CLOSED');
  assert.equal(closed.permit.completionConfirmedBy, users.PTWC.id);
  assert.equal(closed.permit.startDate.getTime(), plannedStart.getTime());
  assert.equal(closed.permit.endDate.getTime(), plannedEnd.getTime());

  const again = await confirmPermitCompletion(prisma, { permitId: permit.id, actor: users.PTWC });
  assert.equal(again.error, 'PERMIT_NOT_ACTIVE');
  await assert.rejects(
    transitionLifecycle(prisma, { permitId: permit.id, expectedStatus: 'CLOSED', toStatus: 'ACTIVE' }),
    LifecycleError
  );
});
test('completion rejects wrong role, wrong scope, incomplete progress, and outside validity', async () => {
  const ready = await makeCompletedActive();
  assert.equal((await confirmPermitCompletion(prisma, { permitId: ready.id, actor: users.ADMIN })).error, 'PTWC_CONFIRMATION_REQUIRED');
  assert.equal((await confirmPermitCompletion(prisma, { permitId: ready.id, actor: users.PTWC2 })).error, 'PERMIT_ACCESS_DENIED');

  const incomplete = await makeActive({ workProgress: 'In Progress', workProgressStatus: 'IN_PROGRESS', progressPercentage: 99 });
  assert.equal((await confirmPermitCompletion(prisma, { permitId: incomplete.id, actor: users.PTWC })).error, 'COMPLETED_PROGRESS_REQUIRED');

  const outside = await makeCompletedActive({ approvedValidityStart: atOffset(-4), approvedValidityEnd: atOffset(-1) });
  assert.equal((await confirmPermitCompletion(prisma, { permitId: outside.id, actor: users.PTWC })).error, 'OUTSIDE_APPROVED_VALIDITY');
  assert.equal((await prisma.permitPlanning.findUnique({ where: { id: outside.id } })).lifecycleStatus, 'ACTIVE');
  assert.equal(completionEligibility({ ...ready, lifecycleStatus: 'APPROVED' }, users.PTWC).eligible, false);
});

test('concurrent completion confirmation produces one transition and one history row', async () => {
  const permit = await makeCompletedActive();
  const results = await Promise.all([
    confirmPermitCompletion(prisma, { permitId: permit.id, actor: users.PTWC }),
    confirmPermitCompletion(prisma, { permitId: permit.id, actor: users.PTWC }),
  ]);
  assert.equal(results.filter((result) => result.permit).length, 1);
  assert.equal(results.filter((result) => !result.permit).length, 1);
  assert.ok(results.some((result) => result.conflict || result.error === 'PERMIT_NOT_ACTIVE'));
  const history = await prisma.permitStatusHistory.findMany({ where: { permitId: permit.id, category: 'LIFECYCLE', toStatus: 'CLOSED' } });
  assert.equal(history.length, 1);
});

test('scheduler recovers valid PTWC confirmation before expiry but never trusts invalid confirmation', async () => {
  const confirmedAt = atOffset(-2);
  const recoverable = await makeCompletedActive({
    approvedValidityStart: atOffset(-4),
    approvedValidityEnd: atOffset(-1),
    completionConfirmedAt: confirmedAt,
    completionConfirmedBy: users.PTWC.id,
  });
  const wrongRole = await makeCompletedActive({
    approvedValidityStart: atOffset(-4),
    approvedValidityEnd: atOffset(-1),
    completionConfirmedAt: confirmedAt,
    completionConfirmedBy: users.PA.id,
  });
  const wrongScope = await makeCompletedActive({
    approvedValidityStart: atOffset(-4),
    approvedValidityEnd: atOffset(-1),
    completionConfirmedAt: confirmedAt,
    completionConfirmedBy: users.PTWC2.id,
  });
  const outsideConfirmation = await makeCompletedActive({
    approvedValidityStart: atOffset(-1),
    approvedValidityEnd: atOffset(8),
    completionConfirmedAt: confirmedAt,
    completionConfirmedBy: users.PTWC.id,
  });

  const result = await runLifecycleScheduler(prisma, { at: new Date() });
  assert.equal(result.closed, 1);
  assert.ok(result.expired >= 2);

  const recovered = await prisma.permitPlanning.findUnique({ where: { id: recoverable.id } });
  assert.equal(recovered.lifecycleStatus, 'CLOSED');
  assert.equal(recovered.closedAt.getTime(), confirmedAt.getTime());
  assert.equal((await prisma.permitPlanning.findUnique({ where: { id: wrongRole.id } })).lifecycleStatus, 'EXPIRED');
  assert.equal((await prisma.permitPlanning.findUnique({ where: { id: wrongScope.id } })).lifecycleStatus, 'EXPIRED');
  assert.equal((await prisma.permitPlanning.findUnique({ where: { id: outsideConfirmation.id } })).lifecycleStatus, 'ACTIVE');

  const historyCount = await prisma.permitStatusHistory.count({ where: { permitId: recoverable.id } });
  const second = await runLifecycleScheduler(prisma, { at: new Date() });
  assert.equal(second.closed, 0);
  assert.equal(await prisma.permitStatusHistory.count({ where: { permitId: recoverable.id } }), historyCount);
});

test('scheduler scans past non-actionable candidates instead of starving later records', async () => {
  const invalidConfirmation = await makeCompletedActive({
    approvedValidityStart: atOffset(-4),
    approvedValidityEnd: atOffset(8),
    completionConfirmedAt: atOffset(-5),
    completionConfirmedBy: users.PTWC.id,
  });
  const overdue = await makePermit({
    status: 'FULLY_APPROVED',
    lifecycleStatus: 'APPROVED',
    approvedValidityStart: atOffset(-4),
    approvedValidityEnd: atOffset(-1),
  });

  const result = await runLifecycleScheduler(prisma, { at: new Date(), limit: 1 });
  assert.ok(result.skipped >= 1);
  assert.equal(result.expired, 1);
  assert.equal((await prisma.permitPlanning.findUnique({ where: { id: invalidConfirmation.id } })).lifecycleStatus, 'ACTIVE');
  assert.equal((await prisma.permitPlanning.findUnique({ where: { id: overdue.id } })).lifecycleStatus, 'EXPIRED');
});

test('rejection and cancellation are terminal and audit reasons are retained', async () => {
  const pending = await makePermit({ status: 'PENDING_AA_APPROVAL', lifecycleStatus: 'PENDING_APPROVAL' });
  const rejected = await rejectPermit(prisma, {
    permitId: pending.id,
    role: 'AA',
    actorId: users.AA.id,
    rejectionReason: 'Risk assessment incomplete',
  });
  assert.equal(rejected.permit.lifecycleStatus, 'REJECTED');
  assert.equal(rejected.permit.status, 'REJECTED_BY_AA');
  assert.equal((await updateWorkProgress(prisma, { permitId: pending.id, actorId: users.ADMIN, workProgress: 'In Progress' })).error, 'NOT_ACTIVE');

  const draft = await makePermit();
  const cancelled = await cancelPermit(prisma, { permitId: draft.id, actorId: users.PA.id, expectedStatus: 'DRAFT', reason: 'Request withdrawn' });
  assert.equal(cancelled.lifecycleStatus, 'CANCELLED');
  assert.ok(cancelled.cancelledAt);
  const history = await prisma.permitStatusHistory.findFirst({ where: { permitId: draft.id, category: 'LIFECYCLE', toStatus: 'CANCELLED' } });
  assert.equal(history.reason, 'Request withdrawn');
  assert.equal(history.actorId, users.PA.id);
});
