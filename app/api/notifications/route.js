import { prisma } from '@/lib/prisma';
import { badRequest, parseId, requireApiUser, validateCsrf } from '@/lib/apiSecurity';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request) {
  const auth = await requireApiUser(request);
  if (auth.response) return auth.response;
  const notifications = await prisma.notification.findMany({
    where: { userId: auth.user.id },
    include: {
      permit: { select: { id: true, permitNumber: true } },
      shift: { select: { id: true, shiftDate: true, shiftType: true } },
    },
    orderBy: { createdAt: 'desc' },
    take: 100,
  });
  const unreadCount = await prisma.notification.count({ where: { userId: auth.user.id, status: 'UNREAD' } });
  return Response.json({ success: true, data: { notifications, unreadCount } }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function PATCH(request) {
  try {
    const csrfError = validateCsrf(request);
    if (csrfError) return csrfError;
    const auth = await requireApiUser(request);
    if (auth.response) return auth.response;
    const body = await request.json();
    const values = Array.isArray(body.ids) ? body.ids : [body.id];
    const ids = [...new Set(values.map((value) => parseId(String(value))).filter(Boolean))];
    if (!ids.length || ids.length > 100) return badRequest('Daftar notifikasi tidak valid.');
    const result = await prisma.notification.updateMany({
      where: { id: { in: ids }, userId: auth.user.id, status: 'UNREAD' },
      data: { status: 'READ', readAt: new Date() },
    });
    return Response.json({ success: true, data: { updated: result.count } });
  } catch (error) {
    console.error('Error updating notifications:', error);
    return Response.json({ success: false, message: 'Gagal memperbarui notifikasi.' }, { status: 500 });
  }
}
