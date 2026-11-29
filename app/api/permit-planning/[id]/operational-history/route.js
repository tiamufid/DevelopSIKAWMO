import { prisma } from '@/lib/prisma';
import { badRequest, canAccessPermit, forbidden, notFound, parseId, requireApiUser } from '@/lib/apiSecurity';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request, { params }) {
  try {
    const auth = await requireApiUser(request, ['ADMIN', 'PTWC', 'PA', 'AA', 'SC']);
    if (auth.response) return auth.response;
    const { id } = await params;
    const permitId = parseId(id);
    if (!permitId) return badRequest('ID permit tidak valid.');
    const permit = await prisma.permitPlanning.findUnique({
      where: { id: permitId },
      include: { user: { select: { role: true } } },
    });
    if (!permit) return notFound('Permit tidak ditemukan.');
    if (!canAccessPermit(auth.user, permit)) return forbidden('Anda tidak diizinkan mengakses riwayat permit ini.');

    const [shifts, progressUpdates, statusHistory] = await Promise.all([
      prisma.operationalShift.findMany({
        where: { permitId },
        include: {
          sessions: {
            include: { opener: { select: { id: true, name: true } }, closer: { select: { id: true, name: true } } },
            orderBy: { segmentNumber: 'asc' },
          },
          compliance: true,
          opener: { select: { id: true, name: true } },
          closer: { select: { id: true, name: true } },
        },
        orderBy: { scheduledStart: 'asc' },
      }),
      prisma.progressUpdate.findMany({
        where: { permitId },
        include: {
          updater: { select: { id: true, name: true, role: true } },
          shift: { select: { id: true, shiftDate: true, shiftType: true } },
          session: { select: { id: true, segmentNumber: true } },
          correctionOf: { select: { id: true, newPercentage: true, actualUpdatedAt: true } },
        },
        orderBy: { actualUpdatedAt: 'asc' },
      }),
      prisma.permitStatusHistory.findMany({
        where: { permitId },
        include: { actor: { select: { id: true, name: true, role: true } } },
        orderBy: [{ effectiveAt: 'asc' }, { createdAt: 'asc' }],
      }),
    ]);

    return Response.json({
      success: true,
      data: { permit, shifts, progressUpdates, statusHistory },
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('Error fetching operational history:', error);
    return Response.json({ success: false, message: 'Gagal memuat riwayat operasional.' }, { status: 500 });
  }
}
