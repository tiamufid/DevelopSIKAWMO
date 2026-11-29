import { prisma } from '@/lib/prisma';
import { normalizeOtherDocumentEntries } from '@/lib/ptwForm';
import { badRequest, conflict, forbidden, notFound, parseId, requireApiUser, validateCsrf } from '@/lib/apiSecurity';
import { submitPermitToPTWC } from '@/lib/permitLifecycleService';
import { assertPermitWorkShift } from '@/lib/permitWorkShift';

export async function POST(request, { params }) {
  try {
    const csrfError = validateCsrf(request);
    if (csrfError) return csrfError;

    const auth = await requireApiUser(request, ['PA', 'ADMIN']);
    if (auth.response) return auth.response;
    const user = auth.user;

    const { id } = await params;
    const permitId = parseId(id);
    if (!permitId) return badRequest('Invalid permit ID');

    const permit = await prisma.permitPlanning.findUnique({ where: { id: permitId } });
    if (!permit) {
      return notFound('Permit not found');
    }
    if (permit.userId !== user.id && user.role !== 'ADMIN') {
      return forbidden('You can only submit your own permits');
    }
    if (permit.status !== 'DRAFT') {
      return badRequest('Only draft permits can be submitted');
    }

    const requiredFields = [
      'workType',
      'workDescription',
      'startDate',
      'endDate',
      'performingAuthority',
      'company',
      'areaAuthority',
      'siteControllerName'
    ];
    const missingFields = requiredFields.filter((field) => {
      const value = permit[field];
      return value == null || (typeof value === 'string' && !value.trim());
    });
    if (missingFields.length) {
      return Response.json({
        success: false,
        message: `Complete the permit fields before submitting: ${missingFields.join(', ')}`
      }, { status: 400 });
    }

    const configuration = await prisma.operationalConfiguration.findUnique({ where: { id: 1 } });
    try {
      assertPermitWorkShift(permit, configuration);
    } catch (error) {
      return badRequest(error.message);
    }

    let documents = {};
    let gasMeasurement = {};
    try {
      documents = typeof permit.relatedDocuments === 'string'
        ? JSON.parse(permit.relatedDocuments || '{}')
        : (permit.relatedDocuments || {});
      gasMeasurement = typeof permit.gasMeasurement === 'string'
        ? JSON.parse(permit.gasMeasurement || '{}')
        : (permit.gasMeasurement || {});
    } catch {
      return Response.json({ success: false, message: 'Invalid permit pack data' }, { status: 400 });
    }

    const requiredDocumentKeys = new Set(['ra', 'jsa']);
    if (permit.workType === 'COLD_WORK') {
      requiredDocumentKeys.add('workProcedure');
    } else if (permit.workType === 'COLD_WORK_BREAKING' || permit.workType === 'HOT_WORK_FLAME') {
      ['icc', 'workProcedure', 'swc'].forEach((key) => requiredDocumentKeys.add(key));
    } else if (permit.workType === 'HOT_WORK_SPARK') {
      requiredDocumentKeys.add('workProcedure');
      const activities = Array.isArray(gasMeasurement.criticalActivities)
        ? gasMeasurement.criticalActivities
        : [];
      if (!activities.length) {
        return Response.json({ success: false, message: 'Select at least one critical work activity' }, { status: 400 });
      }
      if (activities.includes('live_electrical')) requiredDocumentKeys.add('icc');
      if (activities.some((key) => ['working_at_height', 'critical_lift', 'ground_disturbance'].includes(key))) {
        requiredDocumentKeys.add('swc');
      }
    }

    for (const key of requiredDocumentKeys) {
      if (!documents[key]?.checked) {
        return Response.json({
          success: false,
          message: `The ${key} document is required for this permit type`
        }, { status: 400 });
      }
    }

    if (
      documents.other?.checked &&
      normalizeOtherDocumentEntries(documents.other).some((entry) => !entry.description.trim())
    ) {
      return Response.json({
        success: false,
        message: 'PA must specify the name of every other document'
      }, { status: 400 });
    }

    const result = await submitPermitToPTWC(prisma, { permitId, actorId: user.id });
    if (!result) return conflict('Permit status changed. Refresh and review the permit again.');

    const updatedPermit = await prisma.permitPlanning.findUnique({
      where: { id: permitId },
      include: { user: { select: { id: true, name: true, email: true, role: true } } },
    });

    return Response.json({ success: true, message: 'Permit submitted to PTWC for review', data: updatedPermit });
  } catch (error) {
    console.error('Error submitting permit to PTWC:', error);
    return Response.json({ success: false, message: 'Failed to submit permit' }, { status: 500 });
  }
}
