import assert from 'node:assert/strict';
import { AUTH_COOKIE_NAME } from '../lib/authSession.js';

const baseUrl = process.env.PHASE3_BASE_URL || 'http://127.0.0.1:3000';
const parsedBase = new URL(baseUrl);
assert(['localhost', '127.0.0.1'].includes(parsedBase.hostname), 'Phase 3 tests may only run against localhost.');
const origin = parsedBase.origin;
const cronSecret = process.env.CRON_SECRET;
assert.ok(cronSecret && cronSecret.length >= 32, 'CRON_SECRET must be provided for Phase 3 API tests.');
const checks = [];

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

async function api(path, { session = null, method = 'GET', body, requestOrigin = origin, headers = {} } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(requestOrigin ? { Origin: requestOrigin } : {}),
      ...(session ? { Cookie: session } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')) {
    return { status: response.status, headers: response.headers };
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

async function runScheduler(authorization) {
  return api('/api/permit-lifecycle/run', {
    requestOrigin: null,
    headers: authorization ? { Authorization: authorization } : {},
  });
}

function permitPayload(permitNumber, startDate, endDate) {
  return {
    permitNumber,
    workDescription: 'Phase 3 isolated API lifecycle regression',
    workLocation: 'ORF',
    areaName: 'ORF',
    zone: 'PRC',
    coordinates: '10,20',
    workType: 'COLD_WORK',
    riskLevel: 'LOW',
    startDate: startDate.toISOString(),
    endDate: endDate.toISOString(),
    performingAuthority: 'Phase 3 PA',
    company: 'Phase 3 Test Company',
    areaAuthority: 'Phase 3 AA',
    siteControllerName: 'Phase 3 SC',
    relatedDocuments: {
      ra: { checked: true, number: `RA-${permitNumber}` },
      jsa: { checked: true, number: `JSA-${permitNumber}` },
      workProcedure: { checked: true, number: `WP-${permitNumber}` },
    },
    gasMeasurement: {},
  };
}

async function approve(permitId, sessions) {
  let response = await api(`/api/permit-planning/${permitId}/submit`, { session: sessions.PTWC.cookie, method: 'POST', body: {} });
  verify(`submit ${permitId}`, response.status, 200);
  response = await api(`/api/permit-planning/${permitId}/approve`, { session: sessions.AA.cookie, method: 'POST', body: {} });
  verify(`AA approve ${permitId}`, response.status, 200);
  response = await api(`/api/permit-planning/${permitId}/approve`, { session: sessions.SC.cookie, method: 'POST', body: {} });
  verify(`SC approve ${permitId}`, response.status, 200);
  verify(`approval lifecycle ${permitId}`, response.json.data.lifecycleStatus, 'APPROVED');
  return response.json.data;
}

let response = await runScheduler();
verify('scheduler rejects missing secret', response.status, 401);
response = await runScheduler('Bearer wrong-secret');
verify('scheduler rejects wrong secret', response.status, 401);

const sessions = {
  ADMIN: await login('admin@sika.com', 'admin123'),
  PTWC: await login('ptwc@sika.com', 'ptwc123'),
  PTWC2: await login('ptwc2@sika.com', 'ptwc123'),
  AA: await login('aa@sika.com', 'aa123'),
  SC: await login('sc@sika.com', 'sc123'),
};

const suffix = `${Date.now()}`;
const currentStart = new Date(Date.now() - 5 * 60 * 1000);
const currentEnd = new Date(Date.now() + 8 * 60 * 60 * 1000);
const currentPayload = permitPayload(`PH3-${suffix}-ACTIVE`, currentStart, currentEnd);
response = await api('/api/permit-planning', { session: sessions.PTWC.cookie, method: 'POST', body: currentPayload });
verify('create lifecycle API permit', response.status, 201);
const currentPermit = response.json.data;
verify('create starts Draft lifecycle', currentPermit.lifecycleStatus, 'DRAFT');
verify('create starts Not Opened shift', currentPermit.shiftOperationalStatus, 'NOT_OPENED');

response = await api(`/api/permit-planning/${currentPermit.id}/status-history`, { session: sessions.PTWC.cookie });
verify('owner reads initial history', response.status, 200);
verifyTrue('create writes lifecycle and progress history', ['LIFECYCLE', 'WORK_PROGRESS'].every((category) => response.json.data.some((entry) => entry.category === category)));
response = await api(`/api/permit-planning/${currentPermit.id}/status-history`, { session: sessions.PTWC2.cookie });
verify('unrelated PTWC cannot read history', response.status, 403);
response = await api(`/api/permit-planning/${currentPermit.id}/status-history?category=INVALID`, { session: sessions.PTWC.cookie });
verify('history rejects invalid category', response.status, 400);

await approve(currentPermit.id, sessions);
response = await api(`/api/permit-planning/${currentPermit.id}/status-history?category=LIFECYCLE`, { session: sessions.PTWC.cookie });
verify('owner reads lifecycle history', response.status, 200);
verifyTrue('approval history is chronological', response.json.data.every((entry, index, entries) => index === 0 || entries[index - 1].toStatus === entry.fromStatus || entry.fromStatus === 'DRAFT'));
verifyTrue('lifecycle history records Draft to Pending Approval to Approved', response.json.data.some((entry) => entry.fromStatus === 'DRAFT' && entry.toStatus === 'PENDING_APPROVAL') && response.json.data.some((entry) => entry.fromStatus === 'PENDING_APPROVAL' && entry.toStatus === 'APPROVED'));
response = await api(`/api/permit-planning/${currentPermit.id}/status-history`, { session: sessions.AA.cookie });
verify('AA retains history access after approval', response.status, 200);

response = await runScheduler(`Bearer ${cronSecret}`);
verify('authorized scheduler succeeds', response.status, 200);
verifyTrue('scheduler activates current-validity permit', response.json.data.activated >= 1);
response = await api(`/api/permit-planning/${currentPermit.id}`, { session: sessions.PTWC.cookie });
verify('activated permit is Active', response.json.data.lifecycleStatus, 'ACTIVE');
verifyTrue('activation timestamp is recorded', Boolean(response.json.data.activatedAt));

response = await api(`/api/permit-planning/${currentPermit.id}/work-progress`, { session: sessions.PTWC.cookie, method: 'PATCH', body: { workProgress: 'In Progress', progressPercentage: 60 } });
verify('Active permit accepts work progress', response.status, 200);
verify('work progress remains separate from lifecycle', response.json.data.lifecycleStatus, 'ACTIVE');
verify('cumulative progress percentage is stored', response.json.data.progressPercentage, 60);
response = await api(`/api/permit-planning/${currentPermit.id}/status-history?category=WORK_PROGRESS`, { session: sessions.PTWC.cookie });
verify('work progress history is available', response.status, 200);
verifyTrue('work progress history records percentage', response.json.data.some((entry) => entry.toStatus === 'IN_PROGRESS' && entry.details.includes('60')));

const expiredStart = new Date(Date.now() - 4 * 60 * 60 * 1000);
const expiredEnd = new Date(Date.now() - 60 * 60 * 1000);
const expiredPayload = permitPayload(`PH3-${suffix}-EXPIRED`, expiredStart, expiredEnd);
response = await api('/api/permit-planning', { session: sessions.PTWC.cookie, method: 'POST', body: expiredPayload });
verify('create expiry test permit', response.status, 201);
const expiredPermit = response.json.data;
await approve(expiredPermit.id, sessions);
response = await runScheduler(`Bearer ${cronSecret}`);
verify('scheduler expires overdue permit', response.status, 200);
verifyTrue('scheduler reports expiry transition', response.json.data.expired >= 1);
response = await api(`/api/permit-planning/${expiredPermit.id}`, { session: sessions.PTWC.cookie });
verify('overdue permit becomes Expired', response.json.data.lifecycleStatus, 'EXPIRED');
verifyTrue('expiry timestamp is recorded', Boolean(response.json.data.expiredAt));

response = await api(`/api/permit-planning/${expiredPermit.id}`, { session: sessions.PTWC.cookie, method: 'PUT', body: expiredPayload });
verify('terminal permit cannot be edited', response.status, 403);
response = await api(`/api/permit-planning/${expiredPermit.id}/delete`, { session: sessions.PTWC.cookie, method: 'DELETE' });
verify('terminal permit cannot be deleted', response.status, 403);
response = await api(`/api/permit-planning/${expiredPermit.id}/work-progress`, { session: sessions.PTWC.cookie, method: 'PATCH', body: { workProgress: 'In Progress' } });
verify('terminal permit cannot change work progress', response.status, 403);
response = await api(`/api/permit-planning/${expiredPermit.id}/status-history?category=LIFECYCLE`, { session: sessions.ADMIN.cookie });
verify('ADMIN can audit terminal lifecycle', response.status, 200);
const expiryHistory = response.json.data.filter((entry) => entry.toStatus === 'EXPIRED');
verify('expiry has exactly one lifecycle history row', expiryHistory.length, 1);
verify('expiry history is system-generated', expiryHistory[0].source, 'SYSTEM');

response = await runScheduler(`Bearer ${cronSecret}`);
verify('repeated scheduler succeeds', response.status, 200);
response = await api(`/api/permit-planning/${expiredPermit.id}/status-history?category=LIFECYCLE`, { session: sessions.ADMIN.cookie });
verify('repeated scheduler does not duplicate expiry history', response.json.data.filter((entry) => entry.toStatus === 'EXPIRED').length, 1);

response = await api('/api/site-plot-visualization', { session: sessions.PTWC.cookie });
verify('lifecycle map API succeeds', response.status, 200);
verifyTrue('map includes Active permit', response.json.data.allPoints.some((point) => point.id === currentPermit.id && point.lifecycleStatus === 'ACTIVE'));
verifyTrue('map excludes Expired permit', !response.json.data.allPoints.some((point) => point.id === expiredPermit.id));
verifyTrue('map returns only Active lifecycle permits', response.json.data.allPoints.every((point) => point.lifecycleStatus === 'ACTIVE'));

response = await api('/api/dashboard/stats', { session: sessions.ADMIN.cookie });
verify('lifecycle dashboard stats succeeds', response.status, 200);
verifyTrue('dashboard counts Active permit', response.json.data.activePermits >= 1);
verifyTrue('dashboard counts Expired permit', response.json.data.expiredPermits >= 1);
response = await api('/api/dashboard/permits', { session: sessions.PTWC.cookie });
verify('PTWC lifecycle dashboard succeeds', response.status, 200);
verifyTrue('PTWC dashboard counts Active permit', response.json.data.stats.active >= 1);
verifyTrue('PTWC dashboard counts Expired permit', response.json.data.stats.expired >= 1);

response = await api('/api/permit-planning/export', { session: sessions.PTWC.cookie });
verify('lifecycle-compatible Excel export succeeds', response.status, 200);

console.log(JSON.stringify({
  suite: 'phase3-api-regression',
  database: 'isolated-pglite-localhost',
  result: 'passed',
  checks: checks.length,
  evidence: checks,
}, null, 2));
