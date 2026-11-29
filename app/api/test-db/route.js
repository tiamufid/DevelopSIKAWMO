import { prisma } from '@/lib/prisma';
import { notFound, requireApiUser } from '@/lib/apiSecurity';

export async function GET() {
  if (process.env.NODE_ENV !== 'development') return notFound('Not found');

  try {
    const auth = await requireApiUser(null, ['ADMIN']);
    if (auth.response) return auth.response;

    const userCount = await prisma.user.count();
    return Response.json({
      success: true,
      message: 'Database connection successful with Prisma',
      data: {
        userCount,
        database: 'PostgreSQL with Prisma ORM',
        timestamp: new Date().toISOString(),
      },
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('Database connection error:', error);
    return Response.json({ success: false, message: 'Database connection failed' }, { status: 500 });
  }
}

export async function POST() {
  return notFound('Not found');
}
