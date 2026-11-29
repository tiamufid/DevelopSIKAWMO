import { NextResponse } from 'next/server';
import { AUTH_COOKIE_NAME, getSessionCookieOptions } from '@/lib/authSession';
import { validateCsrf } from '@/lib/apiSecurity';

export async function POST(request) {
  const csrfError = validateCsrf(request);
  if (csrfError) return csrfError;

  const response = NextResponse.json(
    { success: true, message: 'Logout successful' },
    { headers: { 'Cache-Control': 'no-store' } }
  );
  response.cookies.set({
    name: AUTH_COOKIE_NAME,
    value: '',
    ...getSessionCookieOptions(0),
  });
  return response;
}
