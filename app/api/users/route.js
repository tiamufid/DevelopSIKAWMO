import { UserModel } from '@/models/User';
import { badRequest, requireApiUser, validateCsrf } from '@/lib/apiSecurity';

const USER_ROLES = ['ADMIN', 'USER', 'PTWC', 'AA', 'SC', 'PA'];

export async function GET() {
  try {
    const auth = await requireApiUser(null, ['ADMIN']);
    if (auth.response) return auth.response;

    const users = await UserModel.getAllUsers();
    return Response.json({ success: true, data: users }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('Error fetching users:', error);
    return Response.json({ success: false, message: 'Failed to fetch users' }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const csrfError = validateCsrf(request);
    if (csrfError) return csrfError;

    const auth = await requireApiUser(request, ['ADMIN']);
    if (auth.response) return auth.response;

    const body = await request.json();
    const { name, email, password, role = 'USER' } = body;
    if (typeof name !== 'string' || !name.trim()
      || typeof email !== 'string' || !email.trim()
      || typeof password !== 'string' || password.length < 12) {
      return badRequest('Name, a valid email, and a password of at least 12 characters are required');
    }
    if (!USER_ROLES.includes(role)) return badRequest('Invalid user role');

    const normalizedEmail = email.trim().toLowerCase();
    const existingUser = await UserModel.getUserByEmail(normalizedEmail);
    if (existingUser) {
      return Response.json({ success: false, message: 'Email already registered' }, { status: 409 });
    }

    const user = await UserModel.createUser({
      name: name.trim(),
      email: normalizedEmail,
      password,
      role,
    });

    return Response.json({ success: true, message: 'User created successfully', data: user }, { status: 201 });
  } catch (error) {
    console.error('Error creating user:', error);
    return Response.json({ success: false, message: 'Failed to create user' }, { status: 500 });
  }
}
