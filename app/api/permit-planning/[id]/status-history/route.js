import { prisma } from '@/lib/prisma';
import { badRequest, canAccessPermit, forbidden, notFound, parseId, requireApiUser } from '@/lib/apiSecurity';

export const dynamic = 'force-dynamic';

export async function GET(request, { params }) {
  try {
    const auth = await requireApiUser(request, ['ADMIN', 'PTWC', 'PA', 'AA', 'SC']);
    if (auth.response) return auth.response;

    const { id } = await params;
    const permitId = parseId(id);
    if (!permitId) return badRequest('Invalid permit ID');

    const permit = await prisma.permitPlanning.findUnique({
      where: { id: permitId },
      include: { user: { select: { role: true } } },
    });
    if (!permit) return notFound('Permit not found');
    if (!canAccessPermit(auth.user, permit)) return forbidden('You are not allowed to access this permit history');

    const category = new URL(request.url).searchParams.get('category');
    const allowedCategories = ['LIFECYCLE', 'APPROVAL', 'SHIFT_OPERATIONAL', 'WORK_PROGRESS'];
    if (category && !allowedCategories.includes(category)) return badRequest('Invalid status category');

    const history = await prisma.permitStatusHistory.findMany({
      where: { permitId, ...(category && { category }) },
      include: { actor: { select: { id: true, name: true, role: true } } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });

    return Response.json(
      { success: true, data: history },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error) {
    console.error('Error fetching permit status history:', error);
    return Response.json({ success: false, message: 'Failed to fetch permit status history' }, { status: 500 });
  }
}
