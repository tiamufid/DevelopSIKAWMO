import { prisma } from '@/lib/prisma';
import { badRequest, conflict, forbidden, notFound, parseId, requireApiUser, validateCsrf } from '@/lib/apiSecurity';
import { LifecycleError, approvePermit, rejectPermit } from '@/lib/permitLifecycleService';
import { assertPermitWorkShift } from '@/lib/permitWorkShift';

const permitIncludes = {
  user: { select: { id: true, name: true, email: true } },
  aaApprover: { select: { id: true, name: true, email: true } },
  scApprover: { select: { id: true, name: true, email: true } },
};

export async function POST(request, { params }) {
  try {
    const csrfError = validateCsrf(request);
    if (csrfError) return csrfError;

    const auth = await requireApiUser(request, ['AA', 'SC']);
    if (auth.response) return auth.response;
    const user = auth.user;

    const { id } = await params;
    const permitId = parseId(id);
    if (!permitId) return badRequest('Invalid permit ID');

    const body = await request.json();
    if (body.comments != null && typeof body.comments !== 'string') {
      return badRequest('Comments must be a string');
    }

    const configuration = await prisma.operationalConfiguration.findUnique({ where: { id: 1 } });
    const permit = await prisma.permitPlanning.findUnique({ where: { id: permitId } });
    if (!permit) return notFound('Permit not found');
    try {
      assertPermitWorkShift(permit, configuration);
    } catch (error) {
      return badRequest(error.message);
    }

    const result = await approvePermit(prisma, {
      permitId,
      role: user.role,
      actorId: user.id,
      comments: body.comments || null,
    });
    if (result.error === 'NOT_FOUND') return notFound('Permit not found');
    if (result.error === 'INVALID_STATE') {
      return conflict(`Permit is not in a state that can be approved by ${user.role}`);
    }
    if (result.conflict) return conflict('Permit status changed. Refresh and review the permit again.');

    const updatedPermit = await prisma.permitPlanning.findUnique({
      where: { id: permitId },
      include: permitIncludes,
    });

    return Response.json({
      success: true,
      message: user.role === 'SC'
        ? 'Permit fully approved; activation follows the approved validity period'
        : 'Permit approved by AA',
      data: updatedPermit,
    });
  } catch (error) {
    if (error instanceof LifecycleError) {
      return Response.json({ success: false, message: error.message }, { status: error.status });
    }
    console.error('Error approving permit:', error);
    return Response.json({ success: false, message: 'Failed to approve permit' }, { status: 500 });
  }
}

export async function PUT(request, { params }) {
  try {
    const csrfError = validateCsrf(request);
    if (csrfError) return csrfError;

    const auth = await requireApiUser(request, ['AA', 'SC']);
    if (auth.response) return auth.response;
    const user = auth.user;

    const { id } = await params;
    const permitId = parseId(id);
    if (!permitId) return badRequest('Invalid permit ID');

    const body = await request.json();
    const rejectionReason = typeof body.rejectionReason === 'string' ? body.rejectionReason.trim() : '';
    if (!rejectionReason) return badRequest('Rejection reason is required');

    const result = await rejectPermit(prisma, {
      permitId,
      role: user.role,
      actorId: user.id,
      rejectionReason,
    });
    if (result.error === 'NOT_FOUND') return notFound('Permit not found');
    if (result.error === 'INVALID_STATE') {
      return forbidden(`Permit cannot be rejected by ${user.role} in its current state`);
    }
    if (result.conflict) return conflict('Permit status changed. Refresh and review the permit again.');

    const updatedPermit = await prisma.permitPlanning.findUnique({
      where: { id: permitId },
      include: {
        ...permitIncludes,
        rejector: { select: { id: true, name: true, email: true } },
      },
    });

    return Response.json({
      success: true,
      message: `Permit rejected by ${user.role}`,
      data: updatedPermit,
    });
  } catch (error) {
    console.error('Error rejecting permit:', error);
    return Response.json({ success: false, message: 'Failed to reject permit' }, { status: 500 });
  }
}
