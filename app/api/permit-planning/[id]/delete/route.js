import { prisma } from '@/lib/prisma';
import { badRequest, canDeletePermit, conflict, forbidden, notFound, parseId, requireApiUser, validateCsrf } from '@/lib/apiSecurity';

// DELETE - Delete permit (hanya PTWC owner atau ADMIN)
export async function DELETE(request, { params }) {
  try {
    const csrfError = validateCsrf(request);
    if (csrfError) return csrfError;

    const auth = await requireApiUser(request, ['PTWC', 'PA', 'ADMIN']);
    if (auth.response) return auth.response;

    const { id } = await params;
    const permitId = parseId(id);
    if (!permitId) return badRequest('Invalid permit ID');

    const permit = await prisma.permitPlanning.findUnique({
      where: { id: permitId },
      include: {
        user: true
      }
    });

    if (!permit) {
      return notFound('Permit not found');
    }
    if (!canDeletePermit(auth.user, permit)) {
      return forbidden('You are not allowed to delete this permit');
    }

    const deleted = await prisma.permitPlanning.deleteMany({
      where: {
        id: permitId,
        status: 'DRAFT',
        lifecycleStatus: 'DRAFT',
      },
    });
    if (deleted.count !== 1) {
      return conflict('Permit changed before deletion. Refresh the permit list.');
    }

    return Response.json({
      success: true,
      message: 'Permit deleted successfully',
      data: { id: permitId }
    });

  } catch (error) {
    console.error('Error deleting permit:', error);
    
    return Response.json({
      success: false,
      message: 'Failed to delete permit'
    }, { status: 500 });
  }
}
