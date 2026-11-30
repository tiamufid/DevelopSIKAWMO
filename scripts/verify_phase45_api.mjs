import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import bcrypt from 'bcryptjs';
import { resolveOperationalShift } from '../lib/operationalShift.js';

const execFileAsync = promisify(execFile);
const root = path.resolve(import.meta.dirname, '..');
const dataDir = await mkdtemp(path.join(tmpdir(), 'sikawmo-phase45-api-'));
const databaseUrl = 'postgresql://postgres:postgres@127.0.0.1:55439/postgres?connection_limit=1&pgbouncer=true';
const origin = 'http://127.0.0.1:3017';
const authSecret = 'sikawmo-phase45-local-auth-secret-2026';
const cronSecret = 'sikawmo-phase45-local-cron-secret-2026';
const env = {
  ...process.env,
  DATABASE_URL: databaseUrl,
  DIRECT_URL: databaseUrl,
  AUTH_SECRET: authSecret,
  CRON_SECRET: cronSecret,
  NODE_ENV: 'development',
  NEXT_TELEMETRY_DISABLED: '1',
};
Object.assign(process.env, env);

const { PrismaClient } = await import('@prisma/client');
const { AUTH_COOKIE_NAME } = await import('../lib/authSession.js');
const checks = [];
let db;
let server;
let next;
let prisma;
let nextOutput = '';

function passed(name, details = {}) {
  checks.push({ name, result: 'passed', ...details });
}

function verify(name, actual, expected) {
  assert.equal(actual, expected, name);
  passed(name, { actual, expected });
}

function verifyTrue(name, condition, details = {}) {
  assert.ok(condition, name);
  passed(name, details);
}

async function api(pathname, { session = null, method = 'GET', body, requestOrigin = origin, headers = {} } = {}) {
  const response = await fetch(`${origin}${pathname}`, {
    method,
    headers: {
      ...(requestOrigin ? { Origin: requestOrigin } : {}),
      ...(session ? { Cookie: session } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(90000),
  });
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')) {
    const bytes = Buffer.from(await response.arrayBuffer());
    return { status: response.status, headers: response.headers, bytes };
  }
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: response.status, headers: response.headers, json, text };
}

async function login(email, password) {
  const response = await api('/api/auth/login', { method: 'POST', body: { email, password } });
  verify(`login ${email}`, response.status, 200);
  const setCookie = response.headers.getSetCookie().find((value) => value.startsWith(`${AUTH_COOKIE_NAME}=`));
  assert.ok(setCookie, 'Session cookie must be set.');
  return { cookie: setCookie.split(';')[0], user: response.json.user };
}

function permitPayload(permitNumber, workShift, startDate, endDate) {
  return {
    permitNumber,
    workShift,
    workDescription: 'Phase 4-5 isolated HTTP operational regression',
    workLocation: 'ORF',
    areaName: 'ORF',
    zone: 'PRC',
    coordinates: '10,20',
    workType: 'COLD_WORK',
    riskLevel: 'LOW',
    startDate: startDate.toISOString(),
    endDate: endDate.toISOString(),
    performingAuthority: 'Phase 4-5 PA',
    company: 'Phase 4-5 Test Company',
    areaAuthority: 'Phase 4-5 AA',
    siteControllerName: 'Phase 4-5 SC',
    relatedDocuments: {
      ra: { checked: true, number: `RA-${permitNumber}` },
      jsa: { checked: true, number: `JSA-${permitNumber}` },
      workProcedure: { checked: true, number: `WP-${permitNumber}` },
    },
    gasMeasurement: {},
  };
}

async function waitForNextReady() {
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    if (next?.exitCode != null) throw new Error(`Next.js exited early with code ${next.exitCode}`);
    try {
      const response = await fetch(`${origin}/login`, { signal: AbortSignal.timeout(3000) });
      if (response.status < 500) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error('Next.js did not become ready within 120 seconds.');
}

try {
  db = await PGlite.create(dataDir);
  server = new PGLiteSocketServer({ db, host: '127.0.0.1', port: 55439, maxConnections: 10 });
  await server.start();

  await execFileAsync(process.execPath, [
    path.join(root, 'node_modules', 'prisma', 'build', 'index.js'),
    'migrate', 'deploy',
  ], { cwd: root, env, maxBuffer: 10 * 1024 * 1024 });

  prisma = new PrismaClient();
  const password = await bcrypt.hash('phase45-password', 10);
  for (const [name, email, role] of [
    ['Phase 4-5 Admin', 'phase45-admin@sika.test', 'ADMIN'],
    ['Phase 4-5 PTWC', 'phase45-ptwc@sika.test', 'PTWC'],
    ['Phase 4-5 PTWC 2', 'phase45-ptwc2@sika.test', 'PTWC'],
    ['Phase 4-5 PTWC 3', 'phase45-ptwc3@sika.test', 'PTWC'],
    ['Phase 4-5 PA', 'phase45-pa@sika.test', 'PA'],
    ['Phase 4-5 AA', 'phase45-aa@sika.test', 'AA'],
    ['Phase 4-5 AA 2', 'phase45-aa2@sika.test', 'AA'],
    ['Phase 4-5 SC', 'phase45-sc@sika.test', 'SC'],
    ['Phase 4-5 SC 2', 'phase45-sc2@sika.test', 'SC'],
  ]) {
    await prisma.user.create({ data: { name, email, password, role } });
  }
  await prisma.$disconnect();
  prisma = null;

  next = spawn(
    process.execPath,
    [path.join(root, 'node_modules', 'next', 'dist', 'bin', 'next'), 'dev', '--turbopack', '--port', '3017'],
    { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  next.stdout.on('data', (chunk) => { nextOutput += chunk.toString(); });
  next.stderr.on('data', (chunk) => { nextOutput += chunk.toString(); });
  await waitForNextReady();

  let response = await api('/api/operational-config');
  verify('operational config requires authentication', response.status, 401);

  const sessions = {
    ADMIN: await login('phase45-admin@sika.test', 'phase45-password'),
    PTWC: await login('phase45-ptwc@sika.test', 'phase45-password'),
    PTWC2: await login('phase45-ptwc2@sika.test', 'phase45-password'),
    PTWC3: await login('phase45-ptwc3@sika.test', 'phase45-password'),
    PA: await login('phase45-pa@sika.test', 'phase45-password'),
    AA: await login('phase45-aa@sika.test', 'phase45-password'),
    AA2: await login('phase45-aa2@sika.test', 'phase45-password'),
    SC: await login('phase45-sc@sika.test', 'phase45-password'),
    SC2: await login('phase45-sc2@sika.test', 'phase45-password'),
  };

  response = await api('/api/operational-config', { session: sessions.ADMIN.cookie });
  verify('admin reads operational config', response.status, 200);
  verify('shifts are disabled by default', response.json.data.dayShiftEnabled, false);
  verify('night shift is disabled by default', response.json.data.nightShiftEnabled, false);

  response = await api('/api/operational-config', {
    session: sessions.PTWC.cookie,
    method: 'PATCH',
    body: { dayShiftEnabled: true, nightShiftEnabled: true, reminderLeadMinutes: 60, policyReference: 'Test policy' },
  });
  verify('non-admin cannot change shift policy', response.status, 403);

  response = await api('/api/operational-config', {
    session: sessions.ADMIN.cookie,
    method: 'PATCH',
    body: { dayShiftEnabled: true, nightShiftEnabled: true, reminderLeadMinutes: 60, policyReference: '' },
  });
  verify('Admin can enable both individual shifts without a policy reference', response.status, 200);
  verify('no approval reference is generated', response.json.data.policyReference, null);

  response = await api('/api/operational-config', {
    session: sessions.ADMIN.cookie,
    method: 'PATCH',
    body: { dayShiftEnabled: true, nightShiftEnabled: true, reminderLeadMinutes: 120, policyReference: 'Isolated Phase 4-5 test policy' },
  });
  verify('admin enables shifts with policy reference', response.status, 200);
  verify('day shift enabled', response.json.data.dayShiftEnabled, true);
  verify('night shift enabled', response.json.data.nightShiftEnabled, true);
  verify('combined shift remains disabled with both individual shifts enabled', response.json.data.combinedShiftEnabled, false);
  verify('configuration records authenticated Admin', response.json.data.updatedBy, sessions.ADMIN.user.id);
  response = await api('/api/operational-config', {
    session: sessions.ADMIN.cookie, method: 'PATCH',
    body: { dayShiftEnabled: true, nightShiftEnabled: true, reminderLeadMinutes: 120, policyReference: 'Test policy', combinedShiftEnabled: true },
  });
  verify('configuration rejects enabling the combined shift', response.status, 400);
  response = await api('/api/operational-config', {
    session: sessions.ADMIN.cookie, method: 'PATCH',
    body: { dayShiftEnabled: true, nightShiftEnabled: true, reminderLeadMinutes: 120 },
  });
  verify('Admin can save reminder settings without re-entering an existing policy reference', response.status, 200);
  verify('existing shift approval reference is retained', response.json.data.policyReference, 'Isolated Phase 4-5 test policy');

  const now = new Date();
  const currentShift = resolveOperationalShift(now);
  const startDate = new Date(now.getTime() - 5 * 60 * 1000);
  const endDate = new Date(now.getTime() + 90 * 60 * 1000);
  const suffix = `${Date.now()}`;
  const payload = permitPayload(`PH45-${suffix}`, currentShift.shiftType, startDate, endDate);

  response = await api('/api/permit-planning', {
    session: sessions.PTWC.cookie,
    method: 'POST',
    body: { ...payload, workShift: undefined },
  });
  verify('enabled policy rejects missing work shift', response.status, 400);

  response = await api('/api/permit-planning', {
    session: sessions.PTWC.cookie,
    method: 'POST',
    body: { ...payload, workShift: 'INVALID' },
  });
  verify('create rejects invalid work shift', response.status, 400);

  response = await api('/api/permit-planning', { session: sessions.PTWC.cookie, method: 'POST', body: payload });
  verify('create permit with assigned shift', response.status, 201);
  const permit = response.json.data;
  verify('create stores assigned shift', permit.workShift, currentShift.shiftType);
  verify('create starts Draft lifecycle', permit.lifecycleStatus, 'DRAFT');
  verify('create starts Not Opened operational status', permit.shiftOperationalStatus, 'NOT_OPENED');

  response = await api(`/api/permit-planning/${permit.id}`, {
    session: sessions.PTWC.cookie,
    method: 'PUT',
    body: { ...payload, workShift: undefined },
  });
  verify('edit without shift preserves approved assignment', response.status, 200);
  verify('edit preserves work shift', response.json.data.workShift, currentShift.shiftType);

  const paPayload = permitPayload(`PH45-PA-${suffix}`, currentShift.shiftType, startDate, endDate);
  response = await api('/api/permit-planning', { session: sessions.PA.cookie, method: 'POST', body: paPayload });
  verify('PA creates permit request', response.status, 201);
  const paPermit = response.json.data;
  verify('PA selects exactly one assigned shift', paPermit.workShift, currentShift.shiftType);
  verify('PA schedule keeps explicit start time', paPermit.startDate, startDate.toISOString());
  verify('PA schedule keeps explicit end time', paPermit.endDate, endDate.toISOString());
  response = await api(`/api/permit-planning/${paPermit.id}/submit-to-ptwc`, { session: sessions.PA.cookie, method: 'POST', body: {} });
  verify('PA submits request to PTWC queue', response.status, 200);
  response = await api(`/api/permit-planning/${paPermit.id}`, {
    session: sessions.PTWC.cookie, method: 'PUT',
    body: { ...paPayload, startDate: new Date(startDate.getTime() - 60000).toISOString() },
  });
  verify('PTWC cannot change the submitted PA schedule', response.status, 403);
  for (const [label, session] of [['PTWC', sessions.PTWC], ['PTWC2', sessions.PTWC2], ['PTWC3', sessions.PTWC3]]) {
    response = await api('/api/notifications', { session: session.cookie });
    verify(`${label} receives role-wide PTWC approval notification`, response.status, 200);
    verifyTrue(`${label} pending PTWC notification is deduplicated per recipient`, response.json.data.notifications.some((notification) => notification.permitId === paPermit.id && notification.type === 'PENDING_APPROVAL'));
  }
  response = await api(`/api/permit-planning/${paPermit.id}`, {
    session: sessions.PTWC.cookie,
    method: 'PUT',
    body: { ...paPayload, permitNumber: paPayload.permitNumber, startDate: paPermit.startDate, endDate: paPermit.endDate },
  });
  verify('PTWC reviews PA request and assigns permit number', response.status, 200);
  response = await api(`/api/permit-planning/${paPermit.id}/submit`, { session: sessions.PTWC.cookie, method: 'POST', body: {} });
  verify('PTWC submits PA request to AA', response.status, 200);
  for (const [label, session] of [['AA', sessions.AA], ['AA2', sessions.AA2]]) {
    response = await api('/api/notifications', { session: session.cookie });
    verifyTrue(`${label} receives AA approval notification`, response.json.data.notifications.some((notification) => notification.permitId === paPermit.id && notification.dedupeKey.endsWith(`:user:${session.user.id}`)));
  }
  response = await api(`/api/permit-planning/${paPermit.id}/approve`, { session: sessions.AA.cookie, method: 'POST', body: {} });
  verify('AA approves PA request', response.status, 200);
  for (const [label, session] of [['SC', sessions.SC], ['SC2', sessions.SC2]]) {
    response = await api('/api/notifications', { session: session.cookie });
    verifyTrue(`${label} receives SC approval notification`, response.json.data.notifications.some((notification) => notification.permitId === paPermit.id && notification.dedupeKey.endsWith(`:user:${session.user.id}`)));
  }

  response = await api(`/api/permit-planning/${permit.id}/open`, {
    session: sessions.PTWC.cookie,
    method: 'POST',
    body: { formalPtwRequirementsConfirmed: true },
  });
  verify('draft permit cannot be opened', response.status, 409);

  response = await api(`/api/permit-planning/${permit.id}/submit`, { session: sessions.PTWC.cookie, method: 'POST', body: {} });
  verify('PTWC submits permit for approval', response.status, 200);
  response = await api(`/api/permit-planning/${permit.id}/approve`, { session: sessions.AA.cookie, method: 'POST', body: {} });
  verify('AA approval succeeds through HTTP route', response.status, 200);
  response = await api(`/api/permit-planning/${permit.id}/approve`, { session: sessions.SC.cookie, method: 'POST', body: {} });
  verify('SC approval succeeds through HTTP route', response.status, 200);
  verify('permit becomes Fully Approved lifecycle', response.json.data.lifecycleStatus, 'APPROVED');

  response = await api('/api/permit-lifecycle/run');
  verify('scheduler rejects missing secret', response.status, 401);
  response = await api('/api/permit-lifecycle/run', { requestOrigin: null, headers: { Authorization: 'Bearer wrong-secret' } });
  verify('scheduler rejects wrong secret', response.status, 401);
  response = await api('/api/permit-lifecycle/run', { requestOrigin: null, headers: { Authorization: `Bearer ${cronSecret}` } });
  verify('combined scheduler succeeds', response.status, 200);
  verifyTrue('combined scheduler returns operational result', Boolean(response.json.data.operational));
  response = await api('/api/permit-lifecycle/run', { requestOrigin: null, headers: { Authorization: `Bearer ${cronSecret}` } });
  verify('second scheduler pass sends approaching-expiration reminder', response.status, 200);

  response = await api(`/api/permit-planning/${permit.id}`, { session: sessions.PTWC.cookie });
  verify('activated permit becomes Active', response.json.data.lifecycleStatus, 'ACTIVE');
  verify('activation requires opening confirmation', response.json.data.shiftOperationalStatus, 'AWAITING_OPENING');

  response = await api('/api/notifications', { session: sessions.PTWC.cookie });
  verify('notification feed disables caching', response.headers.get('cache-control'), 'no-store');
  verifyTrue('approaching-expiration reminder is present', response.json.data.notifications.some((notification) => notification.permitId === permit.id && notification.type === 'APPROACHING_EXPIRATION'));
  verify('expiration reminder is not duplicated', response.json.data.notifications.filter((notification) => notification.permitId === permit.id && notification.type === 'APPROACHING_EXPIRATION').length, 1);

  response = await api(`/api/permit-planning/${permit.id}/open`, {
    session: sessions.PTWC2.cookie,
    method: 'POST',
    body: { formalPtwRequirementsConfirmed: true },
  });
  verify('unassigned PTWC cannot open permit', response.status, 403);

  response = await api(`/api/permit-planning/${permit.id}/open`, {
    session: sessions.PTWC.cookie,
    method: 'POST',
    body: { formalPtwRequirementsConfirmed: false },
  });
  verify('opening requires formal PTW confirmation', response.status, 400);

  response = await api(`/api/permit-planning/${permit.id}/open`, {
    session: sessions.PTWC.cookie,
    method: 'POST',
    body: { formalPtwRequirementsConfirmed: true, remarks: 'Formal opening confirmed in isolated test' },
  });
  verify('assigned PTWC opens permit', response.status, 200);
  verify('opening sets operational Open status', response.json.data.shiftOperationalStatus, 'OPEN');
  const operationalShiftId = response.json.data.currentOperationalShiftId;
  verifyTrue('opening creates current operational shift', Number.isInteger(operationalShiftId));

  response = await api('/api/site-plot-visualization', { session: sessions.PTWC.cookie });
  verify('site plot API requires authorized active data', response.status, 200);
  verify('site plot API disables caching', response.headers.get('cache-control'), 'no-store');
  const mapPermit = response.json.data.allPoints.find((item) => item.id === permit.id);
  verifyTrue('open permit is plotted with operational status', mapPermit?.shiftOperationalStatus === 'OPEN');
  verify('map synchronizes cumulative progress', mapPermit?.progressPercentage, 0);
  verify('map statistics count only operational Open as open', response.json.data.statistics.openPermits, 1);

  response = await api('/api/dashboard/permits', { session: sessions.PTWC.cookie });
  verify('PTWC dashboard monitoring loads', response.status, 200);
  verify('dashboard counts Active lifecycle once', response.json.data.stats.active, 1);
  verify('dashboard counts operational Open separately', response.json.data.monitoring.operational.open, 1);
  verify('dashboard reconciles every Active permit', response.json.data.monitoring.reconciliation.balanced, true);
  verify('dashboard reconciliation exposes numeric Active count', response.json.data.monitoring.reconciliation.active, 1);
  verify('dashboard reconciliation exposes numeric categorized count', response.json.data.monitoring.reconciliation.categorized, 1);
  response = await api('/api/dashboard/permits', { session: sessions.PA.cookie });
  verifyTrue('PA dashboard is limited to owned permits', response.json.data.permits.some((item) => item.id === paPermit.id) && !response.json.data.permits.some((item) => item.id === permit.id));
  response = await api('/api/dashboard/permits', { session: sessions.AA.cookie });
  verifyTrue('AA dashboard retains approved permit monitoring access', response.json.data.permits.some((item) => item.id === paPermit.id));
  response = await api('/api/dashboard/permits', { session: sessions.SC.cookie });
  verifyTrue('SC dashboard retains pending approval monitoring access', response.json.data.permits.some((item) => item.id === paPermit.id));

  const dashboardStatusKeys = {
    ACTIVE: ['active', 'activePermits'],
    CLOSED: ['closed', 'completedPermits'],
    PENDING_APPROVAL: ['pendingApproval', 'pendingApprovalPermits'],
    EXPIRED: ['expired', 'expiredPermits'],
  };
  for (const role of ['ADMIN', 'PTWC', 'PA', 'AA', 'SC']) {
    const session = sessions[role].cookie;
    const dashboard = await api('/api/dashboard/permits', { session });
    const stats = await api('/api/dashboard/stats', { session });
    verify(`${role} dashboard permits responds`, dashboard.status, 200);
    verify(`${role} dashboard stats responds`, stats.status, 200);
    const data = dashboard.json.data;
    verify(`${role} dashboard total matches scoped permits`, data.stats.total, data.permits.length);
    for (const [status, [dashboardKey, statsKey]] of Object.entries(dashboardStatusKeys)) {
      const count = data.permits.filter((item) => item.lifecycleStatus === status).length;
      verify(`${role} dashboard ${status} matches scoped permits`, data.stats[dashboardKey], count);
      verify(`${role} stats ${status} matches scoped permits`, stats.json.data[statsKey], count);
    }
  }

  response = await api(`/api/permit-planning/${permit.id}/open`, {
    session: sessions.PTWC.cookie,
    method: 'POST',
    body: { formalPtwRequirementsConfirmed: true },
  });
  verify('duplicate open session is rejected', response.status, 409);

  response = await api(`/api/permit-planning/${permit.id}/progress`, {
    session: sessions.PTWC2.cookie,
    method: 'PATCH',
    body: { percentage: 10, remarks: 'Unauthorized update' },
  });
  verify('unassigned PTWC cannot report progress', response.status, 403);
  response = await api(`/api/permit-planning/${permit.id}/progress`, {
    session: sessions.PA.cookie,
    method: 'PATCH',
    body: { percentage: 10, remarks: 'PA is read-only for operations' },
  });
  verify('PA cannot write cumulative progress', response.status, 403);

  response = await api(`/api/permit-planning/${permit.id}/progress`, {
    session: sessions.PTWC.cookie,
    method: 'PATCH',
    body: { percentage: 0, remarks: '' },
  });
  verify('progress requires remarks', response.status, 400);

  response = await api(`/api/permit-planning/${permit.id}/progress`, {
    session: sessions.PTWC.cookie,
    method: 'PATCH',
    body: { percentage: 0, remarks: 'Initial unchanged progress confirmation' },
  });
  verify('unchanged progress with explanation is accepted', response.status, 200);

  response = await api(`/api/permit-planning/${permit.id}/progress`, {
    session: sessions.PTWC.cookie,
    method: 'PATCH',
    body: { percentage: 60, remarks: 'Cumulative work progress reached sixty percent' },
  });
  verify('PTWC records cumulative progress', response.status, 200);
  verify('progress response preserves lifecycle Active', response.json.data.permit.lifecycleStatus, 'ACTIVE');
  const progressUpdateId = response.json.data.update.id;

  response = await api(`/api/permit-planning/${permit.id}/progress`, {
    session: sessions.PTWC.cookie,
    method: 'PATCH',
    body: { percentage: 50, remarks: 'Unauthorized downward correction' },
  });
  verify('PTWC downward progress correction is rejected', response.status, 403);

  response = await api(`/api/permit-planning/${permit.id}/progress-correction`, {
    session: sessions.PTWC.cookie,
    method: 'POST',
    body: { percentage: 50, correctionOfId: progressUpdateId, reason: 'Unauthorized correction' },
  });
  verify('PTWC cannot use Admin correction route', response.status, 403);

  response = await api(`/api/permit-planning/${permit.id}/progress-correction`, {
    session: sessions.ADMIN.cookie,
    method: 'POST',
    body: { percentage: 50, correctionOfId: progressUpdateId, reason: 'Isolated test verified data-entry correction' },
  });
  verify('Admin downward correction succeeds', response.status, 200);
  verify('Admin correction retains separate audit update', response.json.data.update.isCorrection, true);

  response = await api(`/api/permit-planning/${permit.id}/progress`, {
    session: sessions.PTWC.cookie,
    method: 'PATCH',
    body: { percentage: 60, operationalShiftId, remarks: 'Progress restored after verified Admin correction' },
  });
  verify('PTWC resumes cumulative progress after correction', response.status, 200);

  response = await api(`/api/permit-planning/${permit.id}/operational-history`, { session: sessions.PTWC2.cookie });
  verify('unrelated PTWC cannot read operational history', response.status, 403);
  response = await api(`/api/permit-planning/${permit.id}/operational-history`, { session: sessions.AA.cookie });
  verify('AA retains read-only operational history access', response.status, 200);
  verifyTrue('history includes operational shift', response.json.data.shifts.some((shift) => shift.id === operationalShiftId));
  verifyTrue('history retains original and correction updates', response.json.data.progressUpdates.some((update) => update.id === progressUpdateId && !update.isCorrection) && response.json.data.progressUpdates.some((update) => update.isCorrection));

  response = await api(`/api/permit-planning/${permit.id}/close`, {
    session: sessions.PTWC.cookie,
    method: 'POST',
    body: { remarks: 'Closing without confirmation' },
  });
  verify('manual closure requires explicit confirmation', response.status, 400);
  response = await api(`/api/permit-planning/${permit.id}/close`, {
    session: sessions.PTWC.cookie,
    method: 'POST',
    body: { confirmed: true, remarks: '' },
  });
  verify('manual closure requires remarks', response.status, 400);

  response = await api(`/api/permit-planning/${permit.id}/close`, {
    session: sessions.PTWC.cookie,
    method: 'POST',
    body: { confirmed: true, remarks: 'Temporary closure for isolated HTTP regression' },
  });
  verify('manual temporary closure succeeds', response.status, 200);
  verify('manual closure sets Temporarily Closed', response.json.data.shiftOperationalStatus, 'TEMPORARILY_CLOSED');

  response = await api(`/api/permit-planning/${permit.id}/open`, {
    session: sessions.PTWC.cookie,
    method: 'POST',
    body: { formalPtwRequirementsConfirmed: true, remarks: 'Same-shift reopening confirmed' },
  });
  verify('same-shift reopening succeeds', response.status, 200);
  verify('same-shift reopening creates Open session', response.json.data.shiftOperationalStatus, 'OPEN');

  prisma = new PrismaClient();
  await prisma.permitPlanning.update({ where: { id: permit.id }, data: { ptwcAssignedBy: sessions.PTWC2.user.id } });
  await prisma.$disconnect();
  prisma = null;

  response = await api(`/api/permit-planning/${permit.id}/close`, {
    session: sessions.PTWC.cookie,
    method: 'POST',
    body: { confirmed: true, remarks: 'Temporary closure after assigning a second responsible PTWC' },
  });
  verify('responsible PTWC closes shared permit', response.status, 200);
  for (const [label, session] of [['PTWC', sessions.PTWC], ['PTWC2', sessions.PTWC2]]) {
    response = await api('/api/notifications', { session: session.cookie });
    verifyTrue(`${label} receives shared operational closure notification`, response.json.data.notifications.some((notification) => notification.permitId === permit.id && notification.type === 'TEMPORARY_SHIFT_CLOSURE' && notification.dedupeKey.endsWith(`:user:${session.user.id}`)));
  }
  response = await api(`/api/permit-planning/${permit.id}/open`, {
    session: sessions.PTWC2.cookie,
    method: 'POST',
    body: { formalPtwRequirementsConfirmed: true, remarks: 'Second responsible PTWC confirms reopening' },
  });
  verify('second responsible PTWC can reopen permit', response.status, 200);

  response = await api(`/api/permit-planning/${permit.id}/progress`, {
    session: sessions.PTWC.cookie,
    method: 'PATCH',
    body: { percentage: 100, remarks: 'All permitted work completed in isolated test' },
  });
  verify('100 percent requires explicit completion confirmation', response.status, 400);
  response = await api(`/api/permit-planning/${permit.id}/progress`, {
    session: sessions.PTWC.cookie,
    method: 'PATCH',
    body: { percentage: 100, remarks: 'All permitted work completed in isolated test', confirmCompletion: true },
  });
  verify('confirmed progress closes permit in the same request', response.status, 200);
  verify('completion sets lifecycle Closed', response.json.data.permit.lifecycleStatus, 'CLOSED');
  verify('completion sets operational Closed', response.json.data.permit.shiftOperationalStatus, 'CLOSED');
  verify('completion identity is authenticated PTWC', response.json.data.permit.completionConfirmedBy, sessions.PTWC.user.id);
  response = await api(`/api/permit-planning/${permit.id}/progress`, {
    session: sessions.PTWC.cookie, method: 'PATCH', body: { percentage: 80, remarks: 'Invalid terminal update' },
  });
  verify('closed permit rejects further progress', response.status, 409);
  response = await api(`/api/permit-planning/${permit.id}/work-progress`, {
    session: sessions.PTWC.cookie, method: 'PATCH', body: { workProgress: 'Suspend' },
  });
  verify('removed legacy mutation route returns 404', response.status, 404);

  response = await api('/api/site-plot-visualization', { session: sessions.PTWC.cookie });
  verifyTrue('closed permit is removed from active map', !response.json.data.allPoints.some((item) => item.id === permit.id));
  response = await api('/api/dashboard/permits', { session: sessions.PTWC.cookie });
  verify('dashboard records Closed lifecycle', response.json.data.stats.closed, 1);
  verify('closed permit no longer counts as operational Open', response.json.data.monitoring.operational.open, 0);

  response = await api(`/api/permit-planning/${permit.id}/operational-history`, { session: sessions.ADMIN.cookie });
  verify('Admin reads completed operational audit', response.status, 200);
  const completedShift = response.json.data.shifts.find((shift) => shift.id === operationalShiftId);
  verify('same-shift reopening uses three session segments', completedShift.sessions.length, 3);
  verifyTrue('all session segments are closed after completion', completedShift.sessions.every((session) => Boolean(session.closedAt)));
  verifyTrue('audit records Admin correction action', response.json.data.statusHistory.some((entry) => entry.action === 'ADMIN_PROGRESS_CORRECTION'));

  response = await api('/api/notifications', { session: sessions.PTWC.cookie });
  verify('responsible PTWC reads notifications', response.status, 200);
  verifyTrue('activation notification is present', response.json.data.notifications.some((notification) => notification.type === 'PERMIT_ACTIVATED' && notification.permitId === permit.id));
  verifyTrue('terminal notification is present for permit owner', response.json.data.notifications.some((notification) => notification.type === 'PERMIT_CLOSED' && notification.permitId === permit.id));
  const notificationId = response.json.data.notifications[0]?.id;
  const unreadBefore = response.json.data.unreadCount;
  response = await api('/api/notifications', { session: sessions.PTWC.cookie, method: 'PATCH', body: { id: notificationId } });
  verify('owner marks notification read', response.status, 200);
  response = await api('/api/notifications', { session: sessions.PTWC.cookie });
  verify('unread notification count decreases', response.json.data.unreadCount, Math.max(0, unreadBefore - 1));

  response = await api('/api/notifications', { session: sessions.PTWC2.cookie });
  verify('second responsible PTWC receives terminal notification', response.status, 200);
  verifyTrue('terminal notification is deduplicated for second recipient', response.json.data.notifications.some((notification) => notification.permitId === permit.id && notification.type === 'PERMIT_CLOSED' && notification.dedupeKey.endsWith(`:user:${sessions.PTWC2.user.id}`)));

  response = await api('/api/notifications', { session: sessions.PTWC3.cookie });
  verify('unrelated PTWC notification feed remains isolated', response.status, 200);
  verifyTrue('unrelated PTWC cannot see shared permit notifications', !response.json.data.notifications.some((notification) => notification.permitId === permit.id));

  response = await api(`/api/permit-planning/${permit.id}/progress`, {
    session: sessions.PTWC.cookie,
    method: 'PATCH',
    requestOrigin: null,
    body: { percentage: 70, remarks: 'Cross-origin attempt' },
  });
  verify('operational write rejects missing same-origin proof', response.status, 403);

  response = await api('/api/permit-planning/export', { session: sessions.PTWC.cookie });
  verify('lifecycle-compatible Excel export succeeds after operational flow', response.status, 200);
  verifyTrue('Excel export returns a non-trivial XLSX payload', response.bytes.length > 1000, { bytes: response.bytes.length });

  prisma = new PrismaClient();
  const legacy = await prisma.permitPlanning.create({
    data: {
      permitNumber: `PH45-LEGACY-${suffix}`, userId: sessions.PTWC.user.id,
      workDescription: 'Legacy verification fixture', workLocation: 'ORF', workType: 'COLD_WORK',
      areaName: 'ORF', zone: 'PRC', coordinates: '10,20',
      startDate, endDate, status: 'ACTIVE', lifecycleStatus: 'ACTIVE',
      lifecycleVerificationRequired: true, lifecycleVerificationReason: 'MISSING_WORK_SHIFT',
      aaApprovedBy: sessions.AA.user.id, aaApprovedAt: startDate,
      scApprovedBy: sessions.SC.user.id, scApprovedAt: startDate,
      workProgress: 'New Permit', workProgressStatus: 'NEW_PERMIT', progressPercentage: null,
    },
  });
  await prisma.$disconnect();
  prisma = null;
  const verificationPath = `/api/permit-planning/${legacy.id}/verify-legacy`;
  const review = {
    workShift: currentShift.shiftType, recordsReviewed: true,
    documentReference: 'Test signed PTW record', remarks: 'Reviewed approved shift and signed PTW file',
  };
  response = await api(verificationPath, { session: sessions.PTWC2.cookie, method: 'POST', body: review });
  verify('unassigned PTWC cannot verify a legacy permit', response.status, 403);
  response = await api(verificationPath, { session: sessions.PA.cookie, method: 'POST', body: review });
  verify('PA cannot verify a legacy permit', response.status, 403);
  response = await api(verificationPath, { session: sessions.ADMIN.cookie, method: 'POST', body: { ...review, remarks: '' } });
  verify('legacy verification requires remarks', response.status, 400);
  response = await api(verificationPath, { session: sessions.ADMIN.cookie, method: 'POST', body: review });
  verify('legacy review can be recorded with unresolved validity', response.status, 200);
  verify('missing approved validity blocks verification', response.json.data.cleared, false);
  verify('partial review saves the documented shift', response.json.data.permit.workShift, currentShift.shiftType);
  verify('partial review leaves unknown progress as null', response.json.data.permit.progressPercentage, null);
  response = await api('/api/dashboard/permits', { session: sessions.PTWC.cookie });
  verify('Dashboard counts incomplete verification', response.json.data.monitoring.operational.verificationRequired, 1);
  verify('Dashboard excludes unknown progress from the average', response.json.data.monitoring.analytics.averageActiveProgress, null);
  response = await api('/api/site-plot-visualization', { session: sessions.PTWC.cookie });
  verify('Site Plot preserves unknown cumulative progress', response.json.data.allPoints.find((point) => point.id === legacy.id).progressPercentage, null);
  response = await api(`/api/permit-planning/${legacy.id}/open`, {
    session: sessions.PTWC.cookie, method: 'POST', body: { formalPtwRequirementsConfirmed: true },
  });
  verify('verification-required permit cannot be opened', response.status, 409);
  response = await api(verificationPath, {
    session: sessions.PTWC.cookie, method: 'POST',
    body: { ...review, approvedValidityStart: startDate.toISOString(), approvedValidityEnd: endDate.toISOString(), progressPercentage: 0, neverOpened: true, historicalEvidence: 'Signed register reviewed' },
  });
  verify('responsible PTWC can verify documented assignment with valid approvals', response.status, 200);
  verify('verified legacy permit awaits explicit opening', response.json.data.permit.shiftOperationalStatus, 'AWAITING_OPENING');
  verify('verification restores documented zero progress', response.json.data.permit.progressPercentage, 0);
  verify('verification restores documented approved start', response.json.data.permit.approvedValidityStart, startDate.toISOString());
  verify('verification restores documented approved end', response.json.data.permit.approvedValidityEnd, endDate.toISOString());
  response = await api(`/api/permit-planning/${legacy.id}/operational-history`, { session: sessions.ADMIN.cookie });
  verify('verification creates no historical shifts', response.json.data.shifts.length, 0);
  verify('verification creates no historical progress', response.json.data.progressUpdates.length, 0);
  verifyTrue('verification audit preserves remarks and authenticated PTWC role', response.json.data.statusHistory.some(
    (entry) => entry.action === 'LEGACY_VERIFICATION_CLEARED' && entry.reason === review.remarks && entry.actorId === sessions.PTWC.user.id
      && entry.previousProgress === null && entry.newProgress === 0 && JSON.parse(entry.details).documentReference === review.documentReference
      && JSON.parse(entry.details).actorRole === 'PTWC' && JSON.parse(entry.details).historicalEvidence === 'Signed register reviewed',
  ));
  response = await api('/api/dashboard/permits', { session: sessions.PTWC.cookie });
  verify('Dashboard counts the verified permit as awaiting opening', response.json.data.monitoring.operational.awaitingOpening, 1);
  response = await api('/api/site-plot-visualization', { session: sessions.PTWC.cookie });
  verify('Site Plot shows verified permit awaiting explicit opening', response.json.data.allPoints.find((point) => point.id === legacy.id).shiftOperationalStatus, 'AWAITING_OPENING');

  const firstScheduler = await api('/api/permit-lifecycle/run', { requestOrigin: null, headers: { Authorization: `Bearer ${cronSecret}` } });
  const secondScheduler = await api('/api/permit-lifecycle/run', { requestOrigin: null, headers: { Authorization: `Bearer ${cronSecret}` } });
  verify('repeated scheduler remains successful', secondScheduler.status, 200);
  verifyTrue('first repeated scheduler succeeds', firstScheduler.status === 200);

  console.log(JSON.stringify({
    suite: 'phase45-http-api-regression',
    database: 'isolated-pglite-localhost',
    result: 'passed',
    checks: checks.length,
    evidence: checks,
  }, null, 2));
} catch (error) {
  console.error(error);
  if (nextOutput) console.error(nextOutput.slice(-12000));
  process.exitCode = 1;
} finally {
  if (prisma) await prisma.$disconnect().catch(() => {});
  if (next && next.exitCode == null) {
    next.kill('SIGTERM');
    await Promise.race([
      new Promise((resolve) => next.once('close', resolve)),
      new Promise((resolve) => setTimeout(resolve, 5000)),
    ]);
    if (next.exitCode == null) next.kill('SIGKILL');
  }
  if (server) await server.stop().catch(() => {});
  if (db) await db.close().catch(() => {});
  await rm(dataDir, { recursive: true, force: true });
}
