import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import {
  AUTH_COOKIE_NAME,
  createSessionToken,
  getSessionCookieOptions,
  verifySessionToken,
} from '../lib/authSession.js';

const originalSecret = process.env.AUTH_SECRET;
const originalHours = process.env.AUTH_SESSION_HOURS;
const originalNodeEnv = process.env.NODE_ENV;

after(() => {
  if (originalSecret === undefined) delete process.env.AUTH_SECRET;
  else process.env.AUTH_SECRET = originalSecret;
  if (originalHours === undefined) delete process.env.AUTH_SESSION_HOURS;
  else process.env.AUTH_SESSION_HOURS = originalHours;
  if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = originalNodeEnv;
});

test('session token contains the user subject and configured role', () => {
  process.env.AUTH_SECRET = 'test-secret-with-at-least-32-characters';
  const token = createSessionToken({ id: 42, role: 'ADMIN' });
  const payload = verifySessionToken(token);

  assert.equal(payload.sub, '42');
  assert.equal(payload.role, 'ADMIN');
  assert.equal(payload.iss, 'sikawmo');
  assert.equal(payload.aud, 'sikawmo-web');
});

test('expired session tokens are rejected', async () => {
  process.env.AUTH_SECRET = 'test-secret-with-at-least-32-characters';
  const token = createSessionToken({ id: 42, role: 'PTWC' }, 1);
  await new Promise((resolve) => setTimeout(resolve, 1100));

  assert.throws(() => verifySessionToken(token), /expired/i);
});

test('tampered tokens and tokens signed with another secret are rejected', () => {
  process.env.AUTH_SECRET = 'test-secret-with-at-least-32-characters';
  const token = createSessionToken({ id: 42, role: 'PTWC' });
  const tampered = `${token.slice(0, -1)}${token.endsWith('a') ? 'b' : 'a'}`;
  assert.throws(() => verifySessionToken(tampered));

  process.env.AUTH_SECRET = 'another-secret-with-at-least-32-characters';
  assert.throws(() => verifySessionToken(token));
});

test('session cookie is HttpOnly and Secure only in production', () => {
  process.env.AUTH_SESSION_HOURS = '8';
  process.env.NODE_ENV = 'development';
  assert.deepEqual(getSessionCookieOptions(), {
    httpOnly: true,
    secure: false,
    sameSite: 'lax',
    path: '/',
    maxAge: 28800,
  });

  process.env.NODE_ENV = 'production';
  assert.equal(getSessionCookieOptions().secure, true);
  assert.equal(AUTH_COOKIE_NAME, 'sikawmo_session');
});

test('missing or weak auth secrets are rejected', () => {
  delete process.env.AUTH_SECRET;
  assert.throws(() => createSessionToken({ id: 1, role: 'USER' }), /AUTH_SECRET/);

  process.env.AUTH_SECRET = 'too-short';
  assert.throws(() => createSessionToken({ id: 1, role: 'USER' }), /AUTH_SECRET/);
});
