import jwt from 'jsonwebtoken';

export const AUTH_COOKIE_NAME = 'sikawmo_session';
const JWT_ISSUER = 'sikawmo';
const JWT_AUDIENCE = 'sikawmo-web';

export class AuthConfigurationError extends Error {}

function getAuthSecret() {
  const secret = process.env.AUTH_SECRET;
  if (!secret || secret.length < 32) {
    throw new AuthConfigurationError('AUTH_SECRET harus berisi minimal 32 karakter.');
  }
  return secret;
}

function getSessionSeconds() {
  const hours = Number(process.env.AUTH_SESSION_HOURS || 8);
  if (!Number.isInteger(hours) || hours < 1 || hours > 24) {
    throw new AuthConfigurationError('AUTH_SESSION_HOURS harus berupa bilangan bulat antara 1 dan 24.');
  }
  return hours * 60 * 60;
}

export function createSessionToken(user, expiresInSeconds = getSessionSeconds()) {
  return jwt.sign(
    { sub: String(user.id), role: user.role },
    getAuthSecret(),
    {
      algorithm: 'HS256',
      expiresIn: expiresInSeconds,
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    }
  );
}

export function verifySessionToken(token) {
  const payload = jwt.verify(token, getAuthSecret(), {
    algorithms: ['HS256'],
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE,
  });

  if (typeof payload.sub !== 'string' || !/^\d+$/.test(payload.sub)) {
    throw new Error('Subject sesi tidak valid.');
  }

  return payload;
}

export function getSessionCookieOptions(maxAgeSeconds = getSessionSeconds()) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: maxAgeSeconds,
  };
}
