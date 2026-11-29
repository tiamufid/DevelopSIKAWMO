import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { AUTH_COOKIE_NAME } from '../lib/authSession.js';

const baseUrl = process.env.PHASE2B_BASE_URL || 'http://127.0.0.1:3000';
const parsedBase = new URL(baseUrl);
assert(['localhost', '127.0.0.1'].includes(parsedBase.hostname), 'Phase 2B tests may only run against localhost.');
const origin = parsedBase.origin;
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
    return { status: response.status, headers: response.headers, buffer: Buffer.from(await response.arrayBuffer()) };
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
  verifyTrue(`session cookie flags ${email}`, /HttpOnly/i.test(setCookie) && /SameSite=Lax/i.test(setCookie));
  return { cookie: setCookie.split(';')[0], user: response.json.user };
}

function permitPayload(permitNumber, overrides = {}) {
  const startDate = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const endDate = new Date(startDate.getTime() + 8 * 60 * 60 * 1000);
  return {
    permitNumber,
    workDescription: 'Phase 2B isolated regression permit',
    workLocation: 'ORF',
    areaName: 'ORF',
    zone: 'PRC',
    coordinates: '10,20',
    workType: 'COLD_WORK',
    riskLevel: 'LOW',
    startDate: startDate.toISOString(),
    endDate: endDate.toISOString(),
    performingAuthority: 'Phase 2B PA',
    company: 'Phase 2B Test Company',
    areaAuthority: 'Phase 2B AA',
    siteControllerName: 'Phase 2B SC',
    relatedDocuments: {
      ra: { checked: true, number: `RA-${permitNumber}` },
      jsa: { checked: true, number: `JSA-${permitNumber}` },
      workProcedure: { checked: true, number: `WP-${permitNumber}` },
    },
    gasMeasurement: {},
    ...overrides,
  };
}

let response = await api('/api/permit-planning');
  verify('unauthenticated permit list is rejected', response.status, 401);

  response = await api('/api/auth/login', { method: 'POST', requestOrigin: null, body: { email: 'admin@sika.com', password: 'admin123' } });
  verify('login without origin is rejected', response.status, 403);
  response = await api('/api/auth/login', { method: 'POST', requestOrigin: 'https://example.invalid', body: { email: 'admin@sika.com', password: 'admin123' } });
  verify('cross-origin login is rejected', response.status, 403);

  const sessions = {
    ADMIN: await login('admin@sika.com', 'admin123'),
    PTWC: await login('ptwc@sika.com', 'ptwc123'),
    PTWC2: await login('ptwc2@sika.com', 'ptwc123'),
    AA: await login('aa@sika.com', 'aa123'),
    SC: await login('sc@sika.com', 'sc123'),
    PA: await login('PA@sika.com', 'pawmo2027'),
    USER: await login('operator@sika.com', 'user123'),
  };

  for (const [role, session] of Object.entries(sessions)) {
    const expectedRole = role === 'PTWC2' ? 'PTWC' : role;
    response = await api('/api/auth/me', { session: session.cookie });
    verify(`auth me ${role}`, response.status, 200);
    verify(`auth me role ${role}`, response.json.user.role, expectedRole);
  }

  response = await api('/api/permit-planning', { session: sessions.USER.cookie });
  verify('USER cannot read business permit list', response.status, 403);
  response = await api('/api/dashboard/permits', { session: sessions.USER.cookie });
  verify('USER cannot read business dashboard', response.status, 403);
  response = await api('/api/site-plot-visualization', { session: sessions.USER.cookie });
  verify('USER cannot read operational map', response.status, 403);

  const adminList = await api('/api/permit-planning', { session: sessions.ADMIN.cookie });
  verify('ADMIN permit list succeeds', adminList.status, 200);
  verifyTrue('ADMIN permit list is not empty', adminList.json.data.length > 0, { count: adminList.json.data.length });
  const adminSpoofedList = await api('/api/permit-planning?userId=8&role=PA', { session: sessions.ADMIN.cookie });
  verify('client identity query cannot reduce ADMIN scope', adminSpoofedList.json.data.length, adminList.json.data.length);

  const paList = await api('/api/permit-planning?userId=2&role=PTWC', { session: sessions.PA.cookie });
  verify('PA permit list succeeds', paList.status, 200);
  verifyTrue('PA list remains owner-scoped despite spoofed query', paList.json.data.every((permit) => permit.userId === sessions.PA.user.id));

  const suffix = `${Date.now()}`;
  const directPayload = permitPayload(`PH2B-${suffix}-DIRECT`, { userId: sessions.ADMIN.user.id, role: 'ADMIN' });
  response = await api('/api/permit-planning', { session: sessions.PTWC.cookie, method: 'POST', requestOrigin: null, body: directPayload });
  verify('permit create without origin is rejected', response.status, 403);
  response = await api('/api/permit-planning', { session: sessions.PTWC.cookie, method: 'POST', requestOrigin: 'https://example.invalid', body: directPayload });
  verify('cross-origin permit create is rejected', response.status, 403);
  response = await api('/api/permit-planning', { session: sessions.PTWC.cookie, method: 'POST', body: directPayload });
  verify('PTWC creates permit', response.status, 201);
  const directPermit = response.json.data;
  verify('create ignores client userId', directPermit.userId, sessions.PTWC.user.id);
  verify('create ignores client role and status', directPermit.status, 'DRAFT');
  verify('create initializes lifecycle separately', directPermit.lifecycleStatus, 'DRAFT');
  verify('create initializes shift and progress separately', `${directPermit.shiftOperationalStatus}/${directPermit.workProgressStatus}/${directPermit.progressPercentage}`, 'NOT_OPENED/NEW_PERMIT/0');

  response = await api(`/api/permit-planning/${directPermit.id}`, { session: sessions.PTWC2.cookie });
  verify('other PTWC cannot read unrelated draft', response.status, 403);
  response = await api(`/api/permit-planning/${directPermit.id}`, { session: sessions.PA.cookie });
  verify('PA cannot read another user draft', response.status, 403);
  response = await api(`/api/permit-planning/${directPermit.id}`, { session: sessions.PTWC2.cookie, method: 'PUT', body: directPayload });
  verify('other PTWC cannot update unrelated draft', response.status, 403);
  response = await api(`/api/permit-planning/${directPermit.id}/delete`, { session: sessions.PTWC2.cookie, method: 'DELETE' });
  verify('other PTWC cannot delete unrelated draft', response.status, 403);

  response = await api(`/api/permit-planning/${directPermit.id}`, { session: sessions.PTWC.cookie, method: 'PUT', body: { ...directPayload, workDescription: 'Phase 2B updated description' } });
  verify('owner PTWC updates draft', response.status, 200);
  response = await api(`/api/permit-planning/${directPermit.id}/submit`, { session: sessions.PTWC.cookie, method: 'POST', body: {} });
  verify('owner PTWC submits to AA', response.status, 200);
  verify('submit transitions to AA queue', response.json.data.status, 'PENDING_AA_APPROVAL');
  response = await api(`/api/permit-planning/${directPermit.id}/submit`, { session: sessions.PTWC.cookie, method: 'POST', body: {} });
  verify('duplicate submit is rejected', response.status, 400);

  const ptwcList = await api('/api/permit-planning', { session: sessions.PTWC.cookie });
  verifyTrue('PTWC retains own submitted permit in list', ptwcList.json.data.some((permit) => permit.id === directPermit.id));
  const aaList = await api('/api/permit-planning', { session: sessions.AA.cookie });
  verifyTrue('AA list includes AA queue', aaList.json.data.some((permit) => permit.id === directPermit.id));
  const scBeforeAA = await api('/api/permit-planning', { session: sessions.SC.cookie });
  verifyTrue('SC cannot see permit before AA approval', !scBeforeAA.json.data.some((permit) => permit.id === directPermit.id));

  response = await api(`/api/permit-planning/${directPermit.id}/approve`, { session: sessions.SC.cookie, method: 'POST', body: {} });
  verify('SC cannot approve before AA', response.status, 409);
  response = await api(`/api/permit-planning/${directPermit.id}/approve`, { session: sessions.PTWC.cookie, method: 'POST', body: {} });
  verify('PTWC cannot approve', response.status, 403);
  response = await api(`/api/permit-planning/${directPermit.id}/approve`, { session: sessions.AA.cookie, method: 'POST', requestOrigin: null, body: {} });
  verify('approval without origin is rejected', response.status, 403);
  response = await api(`/api/permit-planning/${directPermit.id}/approve`, { session: sessions.AA.cookie, method: 'POST', body: { comments: 'Phase 2B AA approval' } });
  verify('AA approves', response.status, 200);
  verify('AA approval transitions to SC queue', response.json.data.status, 'PENDING_SC_APPROVAL');
  response = await api(`/api/permit-planning/${directPermit.id}/approve`, { session: sessions.SC.cookie, method: 'POST', body: { comments: 'Phase 2B SC approval' } });
  verify('SC approves', response.status, 200);
  verify('SC approval stops at Fully Approved', response.json.data.status, 'FULLY_APPROVED');
  verify('SC approval sets lifecycle Approved before validity', response.json.data.lifecycleStatus, 'APPROVED');
  verify('SC approval copies approved validity start', response.json.data.approvedValidityStart, directPermit.startDate);
  verify('SC approval copies approved validity end', response.json.data.approvedValidityEnd, directPermit.endDate);
  response = await api(`/api/permit-planning/${directPermit.id}/approve`, { session: sessions.SC.cookie, method: 'POST', body: {} });
  verify('repeated SC approval conflicts', response.status, 409);

  const currentStart = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  const currentEnd = new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString();
  const activePayload = permitPayload(`PH2B-${suffix}-ACTIVE`, { startDate: currentStart, endDate: currentEnd });
  response = await api('/api/permit-planning', { session: sessions.PTWC.cookie, method: 'POST', body: activePayload });
  verify('PTWC creates current-validity permit', response.status, 201);
  const activePermit = response.json.data;
  response = await api(`/api/permit-planning/${activePermit.id}/submit`, { session: sessions.PTWC.cookie, method: 'POST', body: {} });
  verify('current-validity permit is submitted', response.status, 200);
  response = await api(`/api/permit-planning/${activePermit.id}/approve`, { session: sessions.AA.cookie, method: 'POST', body: {} });
  verify('current-validity permit receives AA approval', response.status, 200);
  response = await api(`/api/permit-planning/${activePermit.id}/approve`, { session: sessions.SC.cookie, method: 'POST', body: {} });
  verify('current-validity permit receives SC approval', response.status, 200);
  verify('current-validity permit is initially Approved', response.json.data.lifecycleStatus, 'APPROVED');
  response = await api('/api/permit-planning', { session: sessions.PTWC.cookie });
  verify('read triggers automatic activation', response.status, 200);
  verifyTrue('current-validity permit becomes Active', response.json.data.some((permit) => permit.id === activePermit.id && permit.lifecycleStatus === 'ACTIVE'));
  verifyTrue('future Fully Approved permit stays Approved', response.json.data.some((permit) => permit.id === directPermit.id && permit.lifecycleStatus === 'APPROVED'));

  for (const role of ['ADMIN', 'PTWC', 'AA', 'SC']) {
    response = await api('/api/site-plot-visualization', { session: sessions[role].cookie });
    verify(`map access ${role}`, response.status, 200);
    verifyTrue(`map returns lifecycle ACTIVE permits only ${role}`, response.json.data.allPoints.every((point) => point.lifecycleStatus === 'ACTIVE'));
    verifyTrue(`map includes authorized automatically activated permit ${role}`, response.json.data.allPoints.some((point) => point.id === activePermit.id));
    verifyTrue(`map excludes future Fully Approved permit ${role}`, !response.json.data.allPoints.some((point) => point.id === directPermit.id));
  }
  response = await api('/api/site-plot-visualization', { session: sessions.PA.cookie });
  verify('PA map access succeeds within owned scope', response.status, 200);
  verifyTrue('PA map excludes unrelated active permit', !response.json.data.allPoints.some((point) => point.id === activePermit.id));

  response = await api(`/api/permit-planning/${directPermit.id}`, { session: sessions.AA.cookie });
  verify('AA retains access to permit approved by that AA', response.status, 200);
  response = await api(`/api/permit-planning/${directPermit.id}`, { session: sessions.SC.cookie });
  verify('SC retains access to permit approved by that SC', response.status, 200);
  response = await api(`/api/permit-planning/${directPermit.id}`, { session: sessions.ADMIN.cookie });
  verify('ADMIN can read permit for print support', response.status, 200);

  response = await api(`/api/permit-planning/${activePermit.id}/work-progress`, { session: sessions.PA.cookie, method: 'PATCH', body: { workProgress: 'In Progress', userId: sessions.ADMIN.user.id } });
  verify('PA cannot update work progress', response.status, 403);
  response = await api(`/api/permit-planning/${activePermit.id}/work-progress`, { session: sessions.PTWC2.cookie, method: 'PATCH', body: { workProgress: 'In Progress' } });
  verify('unrelated PTWC cannot update work progress', response.status, 403);
  response = await api(`/api/permit-planning/${directPermit.id}/work-progress`, { session: sessions.PTWC.cookie, method: 'PATCH', body: { workProgress: 'In Progress' } });
  verify('Fully Approved permit cannot update work progress before activation', response.status, 403);
  response = await api(`/api/permit-planning/${activePermit.id}/work-progress`, { session: sessions.PTWC.cookie, method: 'PATCH', body: { workProgress: 'In Progress', progressPercentage: 35, userId: sessions.ADMIN.user.id } });
  verify('owner PTWC updates work progress', response.status, 200);
  verify('work progress ignores client userId', response.json.data.workProgress, 'In Progress');
  verify('progress percentage remains separate', response.json.data.progressPercentage, 35);
  response = await api(`/api/permit-planning/${activePermit.id}/work-progress`, { session: sessions.ADMIN.cookie, method: 'PATCH', body: { workProgress: 'Completed' } });
  verify('ADMIN completes work progress', response.status, 200);
  verify('completed progress does not close lifecycle', response.json.data.lifecycleStatus, 'ACTIVE');
  response = await api(`/api/permit-planning/${activePermit.id}/work-progress`, { session: sessions.PTWC.cookie, method: 'PATCH', body: { workProgress: 'Suspend' } });
  verify('completed work progress cannot be changed', response.status, 403);

  response = await api('/api/permit-planning/export', { session: sessions.PA.cookie });
  verify('PA cannot export permit planning', response.status, 403);
  response = await api('/api/permit-planning/export', { session: sessions.PTWC.cookie });
  verify('PTWC Excel export succeeds', response.status, 200);
  verifyTrue('Excel export returns a non-empty XLSX', response.buffer.length > 1000 && response.buffer.subarray(0, 2).toString() === 'PK', { bytes: response.buffer.length });
  response = await api('/api/permit-planning/export?userId=8', { session: sessions.ADMIN.cookie });
  verify('ADMIN Excel export succeeds', response.status, 200);

  const paPayload = permitPayload(null, { userId: sessions.PTWC2.user.id, role: 'PTWC' });
  response = await api('/api/permit-planning', { session: sessions.PA.cookie, method: 'POST', body: paPayload });
  verify('PA creates request', response.status, 201);
  const paPermit = response.json.data;
  verify('PA create ignores spoofed owner', paPermit.userId, sessions.PA.user.id);
  verify('PA request starts without permit number', paPermit.permitNumber, null);
  response = await api(`/api/permit-planning/${paPermit.id}/submit-to-ptwc`, { session: sessions.PA.cookie, method: 'POST', body: { userId: sessions.ADMIN.user.id } });
  verify('PA submits own request to PTWC', response.status, 200);
  verify('PA submission transitions to PTWC review', response.json.data.status, 'PENDING_PTWC');
  response = await api(`/api/permit-planning/${paPermit.id}`, { session: sessions.PTWC.cookie });
  verify('PTWC can read PA request in review queue', response.status, 200);

  const paReviewPayload = {
    ...paPayload,
    permitNumber: `PH2B-${suffix}-PA`,
    startDate: paPermit.startDate,
    endDate: paPermit.endDate,
  };
  response = await api(`/api/permit-planning/${paPermit.id}`, { session: sessions.PTWC.cookie, method: 'PUT', body: paReviewPayload });
  verify('PTWC edits PA request and assigns document numbers', response.status, 200);
  response = await api(`/api/permit-planning/${paPermit.id}/submit`, { session: sessions.PTWC.cookie, method: 'POST', body: {} });
  verify('PTWC submits reviewed PA request to AA', response.status, 200);
  verify('PTWC assignment is recorded', response.json.data.ptwcAssignedBy, sessions.PTWC.user.id);
  response = await api(`/api/permit-planning/${paPermit.id}`, { session: sessions.PTWC2.cookie });
  verify('unassigned PTWC loses access after PA request leaves queue', response.status, 403);
  response = await api(`/api/permit-planning/${paPermit.id}/approve`, { session: sessions.AA.cookie, method: 'PUT', body: { rejectionReason: 'Phase 2B rejection test' } });
  verify('AA rejects permit in AA queue', response.status, 200);
  verify('AA rejection status is recorded', response.json.data.status, 'REJECTED_BY_AA');
  verify('AA rejection lifecycle is terminal', response.json.data.lifecycleStatus, 'REJECTED');

  const rejectPayload = permitPayload(`PH2B-${suffix}-SC-REJECT`);
  response = await api('/api/permit-planning', { session: sessions.PTWC.cookie, method: 'POST', body: rejectPayload });
  verify('PTWC creates SC rejection test permit', response.status, 201);
  const rejectPermit = response.json.data;
  response = await api(`/api/permit-planning/${rejectPermit.id}/submit`, { session: sessions.PTWC.cookie, method: 'POST', body: {} });
  verify('SC rejection test permit submitted', response.status, 200);
  const concurrentApprovals = await Promise.all([
    api(`/api/permit-planning/${rejectPermit.id}/approve`, { session: sessions.AA.cookie, method: 'POST', body: {} }),
    api(`/api/permit-planning/${rejectPermit.id}/approve`, { session: sessions.AA.cookie, method: 'POST', body: {} }),
  ]);
  verify('concurrent AA approvals have one success', concurrentApprovals.filter((result) => result.status === 200).length, 1);
  verify('concurrent AA approvals have one conflict', concurrentApprovals.filter((result) => result.status === 409).length, 1);
  response = await api(`/api/permit-planning/${rejectPermit.id}/approve`, { session: sessions.SC.cookie, method: 'PUT', body: { rejectionReason: 'Phase 2B SC rejection test' } });
  verify('SC rejects permit in SC queue', response.status, 200);
  verify('SC rejection status is recorded', response.json.data.status, 'REJECTED_BY_SC');
  verify('SC rejection lifecycle is terminal', response.json.data.lifecycleStatus, 'REJECTED');

  response = await api('/api/goals', { session: sessions.PA.cookie, method: 'POST', body: { title: `Phase 2B goal ${suffix}`, description: 'isolated test', status: 'IN_PROGRESS', userId: sessions.ADMIN.user.id } });
  verify('PA creates goal', response.status, 201);
  const goal = response.json.data;
  verify('goal create ignores client userId', goal.userId, sessions.PA.user.id);
  response = await api(`/api/goals/${goal.id}`, { session: sessions.PTWC.cookie });
  verify('other user cannot read goal', response.status, 403);
  response = await api(`/api/goals/${goal.id}`, { session: sessions.PTWC.cookie, method: 'PUT', body: { title: 'spoofed' } });
  verify('other user cannot update goal', response.status, 403);
  response = await api(`/api/goals/${goal.id}`, { session: sessions.PTWC.cookie, method: 'DELETE' });
  verify('other user cannot delete goal', response.status, 403);
  response = await api(`/api/goals/${goal.id}`, { session: sessions.PA.cookie, method: 'PUT', body: { title: `Phase 2B goal ${suffix} updated`, status: 'COMPLETED' } });
  verify('owner updates goal', response.status, 200);
  response = await api(`/api/goals/${goal.id}`, { session: sessions.ADMIN.cookie });
  verify('ADMIN can read goal administratively', response.status, 200);

  response = await api('/api/users', { session: sessions.PA.cookie });
  verify('non-ADMIN cannot list users', response.status, 403);
  response = await api('/api/users', { session: sessions.ADMIN.cookie });
  verify('ADMIN lists users', response.status, 200);
  const newPassword = `Phase2B-${suffix}-Secret`;
  const newUserPayload = { name: 'Phase 2B User', email: `phase2b-${suffix}@example.invalid`, password: newPassword, role: 'USER' };
  response = await api('/api/users', { session: sessions.ADMIN.cookie, method: 'POST', requestOrigin: null, body: newUserPayload });
  verify('user create without origin is rejected', response.status, 403);
  response = await api('/api/users', { session: sessions.ADMIN.cookie, method: 'POST', body: newUserPayload });
  verify('ADMIN creates user', response.status, 201);
  verifyTrue('user response does not expose password', !Object.hasOwn(response.json.data, 'password'));
  const createdUser = await login(newUserPayload.email, newPassword);
  verify('created user can authenticate with hashed password', createdUser.user.role, 'USER');

  response = await api('/api/test-db', { session: sessions.PA.cookie });
  verify('development test-db requires ADMIN', response.status, 403);
  response = await api('/api/test-db', { session: sessions.ADMIN.cookie });
  verify('development test-db GET succeeds for ADMIN', response.status, 200);
  response = await api('/api/test-db', { session: sessions.ADMIN.cookie, method: 'POST', body: {} });
  verify('unsafe test-db user creation remains disabled', response.status, 404);

  response = await api('/api/dashboard/stats', { session: sessions.ADMIN.cookie });
  verify('ADMIN dashboard stats succeeds', response.status, 200);
  verifyTrue('ADMIN dashboard stats includes user count', typeof response.json.data.totalUsers === 'number');
  response = await api('/api/dashboard/stats', { session: sessions.PA.cookie });
  verify('PA dashboard stats succeeds', response.status, 200);
  verifyTrue('PA dashboard stats does not expose user count', !Object.hasOwn(response.json.data, 'totalUsers'));

  const expiredToken = jwt.sign(
    { sub: String(sessions.PTWC.user.id), role: 'PTWC' },
    process.env.AUTH_SECRET,
    { algorithm: 'HS256', expiresIn: -10, issuer: 'sikawmo', audience: 'sikawmo-web' }
  );
  response = await api('/api/permit-planning', { session: `${AUTH_COOKIE_NAME}=${expiredToken}` });
  verify('expired session token is rejected by business API', response.status, 401);

  response = await api('/api/auth/logout', { session: sessions.USER.cookie, method: 'POST', requestOrigin: null });
  verify('logout without origin is rejected', response.status, 403);
  response = await api('/api/auth/logout', { session: sessions.USER.cookie, method: 'POST' });
  verify('same-origin logout succeeds', response.status, 200);

  console.log(JSON.stringify({
    suite: 'phase2b-api-regression',
    database: 'isolated-pglite-localhost',
    result: 'passed',
    checks: checks.length,
    evidence: checks,
  }, null, 2));
