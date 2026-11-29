import { NextResponse } from 'next/server';
import { AuthModel } from '@/models/User';
import { AUTH_COOKIE_NAME, AuthConfigurationError, createSessionToken, getSessionCookieOptions } from '@/lib/authSession';
import { badRequest, validateCsrf } from '@/lib/apiSecurity';

export async function POST(request) {
  try {
    const csrfError = validateCsrf(request);
    if (csrfError) return csrfError;

    const body = await request.json();
    const { email, password } = body;

    // Validasi input
    if (typeof email !== 'string' || typeof password !== 'string' || !email.trim() || !password) {
      return badRequest('Email and password are required');
    }

    // Autentikasi user
    const user = await AuthModel.authenticateUser(email, password);
    
    if (!user) {
      return Response.json({
        success: false,
        message: 'Invalid email or password'
      }, { status: 401 });
    }

    const token = createSessionToken(user);

    await AuthModel.updateLastLogin(user.id);

    // Hapus password dari response
    const { password: _, ...userWithoutPassword } = user;

    const response = NextResponse.json({
      success: true,
      message: 'Login successful',
      user: userWithoutPassword
    });
    response.cookies.set({
      name: AUTH_COOKIE_NAME,
      value: token,
      ...getSessionCookieOptions(),
    });
    return response;
  } catch (error) {
    if (error instanceof AuthConfigurationError) {
      console.error('Login configuration error:', error.message);
      return Response.json({
        success: false,
        message: 'Layanan login belum siap. Hubungi administrator.',
      }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
    }

    console.error('Login error:', error);
    
    return Response.json({
      success: false,
      message: 'Login failed'
    }, { status: 500 });
  }
}
