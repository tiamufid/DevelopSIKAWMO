import { prisma } from '@/lib/prisma';
import { hasExplicitWorkTime, normalizeOtherDocumentEntries } from '@/lib/ptwForm';
import { resolvePermitWorkShift } from '@/lib/permitWorkShift';
import { badRequest, canAccessPermit, canDeletePermit, canEditPermit, forbidden, notFound, parseId, requireApiUser, validateCsrf } from '@/lib/apiSecurity';

// GET - Mendapatkan permit planning berdasarkan ID
export async function GET(request, { params }) {
  try {
    const auth = await requireApiUser(request, ['ADMIN', 'PTWC', 'PA', 'AA', 'SC']);
    if (auth.response) return auth.response;

    const { id } = await params;
    const permitId = parseId(id);
    if (!permitId) return badRequest('Invalid permit ID');

    const permit = await prisma.permitPlanning.findUnique({
      where: { id: permitId },
      include: {
        user: {
          select: {
            id: true,
            name: true,
            email: true,
            role: true
          }
        },
        aaApprover: {
          select: {
            id: true,
            name: true,
            email: true
          }
        },
        scApprover: {
          select: {
            id: true,
            name: true,
            email: true
          }
        }
      }
    });

    if (!permit) {
      return notFound('Permit not found');
    }
    if (!canAccessPermit(auth.user, permit)) {
      return forbidden('You are not allowed to access this permit');
    }
    
    return Response.json({
      success: true,
      data: permit
    });
  } catch (error) {
    console.error('Error fetching permit:', error);
    
    return Response.json({
      success: false,
      message: 'Failed to fetch permit'
    }, { status: 500 });
  }
}

// PUT - Update permit planning
export async function PUT(request, { params }) {
  try {
    const csrfError = validateCsrf(request);
    if (csrfError) return csrfError;

    const auth = await requireApiUser(request, ['ADMIN', 'PTWC', 'PA']);
    if (auth.response) return auth.response;
    const user = auth.user;

    const { id } = await params;
    const permitId = parseId(id);
    if (!permitId) return badRequest('Invalid permit ID');

    const body = await request.json();
    const existingPermit = await prisma.permitPlanning.findUnique({
      where: { id: permitId },
      include: { user: { select: { role: true } } }
    });

    if (!existingPermit) {
      return notFound('Permit not found');
    }
    const canReviewPARequest = user.role === 'PTWC'
      && existingPermit.status === 'PENDING_PTWC'
      && existingPermit.user?.role === 'PA';
    if (!canEditPermit(user, existingPermit)) {
      return forbidden('You are not allowed to edit this permit');
    }

    const configuration = await prisma.operationalConfiguration.findUnique({ where: { id: 1 } });
    let workShift;
    try {
      workShift = resolvePermitWorkShift(body.workShift, configuration, { fallback: existingPermit.workShift });
    } catch (error) {
      return badRequest(error.message);
    }
    const parsedStartDate = new Date(body.startDate);
    const parsedEndDate = new Date(body.endDate);
    if (user.role === 'PA' && (!hasExplicitWorkTime(body.startDate) || !hasExplicitWorkTime(body.endDate))) {
      return badRequest('PA wajib memilih tanggal dan waktu mulai serta selesai.');
    }
    if (Number.isNaN(parsedStartDate.getTime()) || Number.isNaN(parsedEndDate.getTime())) {
      return badRequest('Start date and end date must be valid dates');
    }
    if (parsedEndDate <= parsedStartDate) {
      return badRequest('End date must be after start date');
    }
    if ((canReviewPARequest || ['PENDING_APPROVAL', 'APPROVED', 'ACTIVE'].includes(existingPermit.lifecycleStatus))
        && (workShift !== existingPermit.workShift
          || parsedStartDate.getTime() !== existingPermit.startDate.getTime()
          || parsedEndDate.getTime() !== existingPermit.endDate.getTime())) {
      return forbidden('Jadwal dan shift yang telah diajukan hanya dapat diubah melalui alur koreksi atau amendemen yang berwenang.');
    }
    if (body.permitNumber != null && typeof body.permitNumber !== 'string') {
      return badRequest('Permit number must be a string');
    }

    let documentsForStorage = body.relatedDocuments
      ? (typeof body.relatedDocuments === 'string'
        ? JSON.parse(body.relatedDocuments)
        : { ...body.relatedDocuments })
      : null;
    if (user.role === 'PA' && documentsForStorage) {
      let existingDocuments = {};
      try {
        existingDocuments = typeof existingPermit.relatedDocuments === 'string'
          ? JSON.parse(existingPermit.relatedDocuments || '{}')
          : (existingPermit.relatedDocuments || {});
      } catch {}
      for (const [key, document] of Object.entries(documentsForStorage)) {
        if (document && typeof document === 'object') {
          if (key === 'other') {
            const previousEntries = normalizeOtherDocumentEntries(existingDocuments[key]);
            const entries = normalizeOtherDocumentEntries(document).map((entry, index) => ({
              ...entry,
              number: previousEntries[index]?.number || ''
            }));
            documentsForStorage[key] = {
              ...document,
              entries,
              description: entries.map((entry) => entry.description).filter(Boolean).join(', '),
              number: entries.map((entry) => entry.number).filter(Boolean).join(', ')
            };
          } else {
            documentsForStorage[key] = {
              ...document,
              number: existingDocuments[key]?.number || ''
            };
          }
        }
      }
    } else if (canReviewPARequest && documentsForStorage) {
      let existingDocuments = {};
      try {
        existingDocuments = typeof existingPermit.relatedDocuments === 'string'
          ? JSON.parse(existingPermit.relatedDocuments || '{}')
          : (existingPermit.relatedDocuments || {});
      } catch {}

      const documentKeys = new Set([
        ...Object.keys(existingDocuments),
        ...Object.keys(documentsForStorage)
      ]);
      for (const key of documentKeys) {
        const existingDocument = existingDocuments[key] || {};
        const submittedDocument = documentsForStorage[key] || {};
        if (key === 'other') {
          const existingEntries = normalizeOtherDocumentEntries(existingDocument);
          const submittedEntries = normalizeOtherDocumentEntries(submittedDocument);
          const entries = existingEntries.map((entry, index) => ({
            ...entry,
            number: existingDocument.checked
              ? (submittedEntries[index]?.number || '')
              : (entry.number || '')
          }));
          documentsForStorage[key] = {
            ...submittedDocument,
            checked: Boolean(existingDocument.checked),
            entries,
            description: entries.map((entry) => entry.description).filter(Boolean).join(', '),
            number: entries.map((entry) => entry.number).filter(Boolean).join(', ')
          };
        } else {
          documentsForStorage[key] = {
            ...submittedDocument,
            checked: Boolean(existingDocument.checked),
            description: existingDocument.description || '',
            number: existingDocument.checked
              ? (submittedDocument.number || '')
              : (existingDocument.number || '')
          };
        }
      }
    }

    const permitNumber = user.role === 'PA'
      ? existingPermit.permitNumber
      : (body.permitNumber || existingPermit.permitNumber);

    // Check if permit number is being changed and if the new permit number already exists
    if (permitNumber && permitNumber !== existingPermit.permitNumber) {
      const permitWithSameNumber = await prisma.permitPlanning.findFirst({
        where: { 
          permitNumber,
          id: { not: permitId } // Exclude current permit from check
        }
      });
      
      if (permitWithSameNumber) {
        return Response.json({
          success: false,
          message: 'Permit number already exists. Please use a different permit number.'
        }, { status: 400 });
      }
    }
    
    // Update permit
    const updated = await prisma.permitPlanning.updateMany({
      where: {
        id: permitId,
        status: existingPermit.status,
        lifecycleStatus: existingPermit.lifecycleStatus,
        workShift: existingPermit.workShift,
        workProgress: { not: 'Completed' },
      },
      data: {
        permitNumber,
        workDescription: body.workDescription,
        workLocation: body.workLocation || body.zone,
        areaName: body.areaName || existingPermit.areaName || 'ORF',
        workType: body.workType,
        zone: body.zone || existingPermit.zone || null,
        riskLevel: body.riskLevel,
        workShift,
        startDate: parsedStartDate,
        endDate: parsedEndDate,
        performingAuthority: body.performingAuthority,
        company: body.company,
        areaAuthority: body.areaAuthority,
        siteControllerName: body.siteControllerName,
        safetyMeasures: body.safetyMeasures,
        ppeRequired: body.equipmentNeeded || body.ppeRequired,
        emergencyContact: body.emergencyProcedure || body.emergencyContact,
        relatedDocuments: documentsForStorage
          ? JSON.stringify(documentsForStorage)
          : existingPermit.relatedDocuments,
        equipmentIdentity: body.equipmentIdentity,
        simpleIsolation: body.simpleIsolation ?? existingPermit.simpleIsolation,
        sanctionToTest: body.sanctionToTest ?? existingPermit.sanctionToTest,
        gasMeasurement: body.gasMeasurement ? JSON.stringify(body.gasMeasurement) : existingPermit.gasMeasurement,
        coordinates: body.coordinates ? (typeof body.coordinates === 'string' ? body.coordinates : JSON.stringify(body.coordinates)) : null,
        status: existingPermit.status,
        updatedAt: new Date(),
      },
    });
    if (updated.count !== 1) {
      return Response.json({ success: false, message: 'Permit changed. Refresh before editing.' }, { status: 409 });
    }

    const updatedPermit = await prisma.permitPlanning.findUnique({
      where: { id: permitId },
      include: {
        user: {
          select: {
            id: true,
            name: true,
            email: true,
          },
        },
      },
    });
    
    return Response.json({
      success: true,
      message: 'Permit updated successfully',
      data: updatedPermit
    });
  } catch (error) {
    console.error('Error updating permit:', error);
    
    return Response.json({
      success: false,
      message: 'Failed to update permit'
    }, { status: 500 });
  }
}

// DELETE - Hapus permit planning
export async function DELETE(request, { params }) {
  try {
    const csrfError = validateCsrf(request);
    if (csrfError) return csrfError;

    const auth = await requireApiUser(request, ['ADMIN', 'PTWC', 'PA']);
    if (auth.response) return auth.response;

    const { id } = await params;
    const permitId = parseId(id);
    if (!permitId) return badRequest('Invalid permit ID');

    const existingPermit = await prisma.permitPlanning.findUnique({
      where: { id: permitId }
    });
    if (!existingPermit) return notFound('Permit not found');
    if (!canDeletePermit(auth.user, existingPermit)) {
      return forbidden('You are not allowed to delete this permit');
    }

    const deleted = await prisma.permitPlanning.deleteMany({
      where: { id: permitId, status: 'DRAFT', lifecycleStatus: 'DRAFT' },
    });
    if (deleted.count !== 1) {
      return Response.json({ success: false, message: 'Only unchanged draft permits can be deleted' }, { status: 409 });
    }

    return Response.json({
      success: true,
      message: 'Permit deleted successfully'
    });
  } catch (error) {
    console.error('Error deleting permit:', error);
    return Response.json({
      success: false,
      message: 'Failed to delete permit'
    }, { status: 500 });
  }
}
