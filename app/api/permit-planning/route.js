import { prisma } from '@/lib/prisma';
import { hasExplicitWorkTime, normalizeOtherDocumentEntries } from '@/lib/ptwForm';
import { badRequest, permitScopeWhere, requireApiUser, validateCsrf } from '@/lib/apiSecurity';
import { recordStatusHistory } from '@/lib/permitLifecycleService';
import { runPermitScheduler } from '@/lib/operationalShiftService';
import { resolvePermitWorkShift } from '@/lib/permitWorkShift';

// GET - Mendapatkan semua permit planning
export async function GET(request) {
  try {
    const auth = await requireApiUser(request, ['ADMIN', 'PTWC', 'PA', 'AA', 'SC']);
    if (auth.response) return auth.response;

    await runPermitScheduler(prisma);

    const { searchParams } = new URL(request.url);
    const status = searchParams.get('status');
    const zone = searchParams.get('zone');
    const area = searchParams.get('area') || searchParams.get('areaName');

    const where = permitScopeWhere(auth.user);
    if (status) where.status = status;
    if (zone) where.zone = zone;
    if (area && area !== 'all') where.areaName = area;
    
    const [permits, operationalConfiguration] = await Promise.all([
      prisma.permitPlanning.findMany({
      where: Object.keys(where).length > 0 ? where : undefined,
      include: {
        currentOperationalShift: { select: { shiftDate: true, shiftType: true, scheduledEnd: true } },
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
        },
        rejector: {
          select: {
            id: true,
            name: true,
            email: true
          }
        }
      },
      orderBy: { createdAt: 'desc' }
      }),
      prisma.operationalConfiguration.findUnique({
        where: { id: 1 },
        select: { dayShiftEnabled: true, nightShiftEnabled: true },
      }),
    ]);
    
    return Response.json({
      success: true,
      data: permits,
      operationalConfiguration,
    });
  } catch (error) {
    console.error('Error fetching permit planning:', error);
    
    return Response.json({
      success: false,
      message: 'Failed to fetch permit planning'
    }, { status: 500 });
  }
}

// POST - Membuat permit planning baru
export async function POST(request) {
  try {
    const csrfError = validateCsrf(request);
    if (csrfError) return csrfError;

    const auth = await requireApiUser(request, ['PTWC', 'ADMIN', 'PA']);
    if (auth.response) return auth.response;
    const user = auth.user;

    const body = await request.json();
    const {
      permitNumber,
      workDescription,
      zone,
      workLocation,
      areaName,
      workType,
      riskLevel,
      workShift,
      startDate,
      endDate,
      performingAuthority,
      company,
      areaAuthority,
      siteControllerName,
      safetyMeasures,
      relatedDocuments,
      coordinates,
      equipmentIdentity,
      simpleIsolation,
      sanctionToTest,
      gasMeasurement
    } = body;

    if (!workDescription || (!workLocation && !zone) || !startDate || !endDate) {
      return badRequest('Work description, work location, start date, and end date are required');
    }

    if (typeof workDescription !== 'string' || !workDescription.trim()) {
      return badRequest('Work description must be a non-empty string');
    }

    const parsedStartDate = new Date(startDate);
    const parsedEndDate = new Date(endDate);
    if (user.role === 'PA' && (!hasExplicitWorkTime(startDate) || !hasExplicitWorkTime(endDate))) {
      return badRequest('PA wajib memilih tanggal dan waktu mulai serta selesai.');
    }
    if (Number.isNaN(parsedStartDate.getTime()) || Number.isNaN(parsedEndDate.getTime())) {
      return badRequest('Start date and end date must be valid dates');
    }
    if (parsedEndDate <= parsedStartDate) {
      return badRequest('End date must be after start date');
    }
    if (permitNumber != null && typeof permitNumber !== 'string') {
      return badRequest('Permit number must be a string');
    }

    const configuration = await prisma.operationalConfiguration.findUnique({ where: { id: 1 } });
    let assignedWorkShift;
    try {
      assignedWorkShift = resolvePermitWorkShift(workShift, configuration, { required: true });
    } catch (error) {
      return badRequest(error.message);
    }

    let documentsForStorage = relatedDocuments || null;
    if (user.role === 'PA' && documentsForStorage) {
      try {
        documentsForStorage = typeof documentsForStorage === 'string'
          ? JSON.parse(documentsForStorage)
          : { ...documentsForStorage };
        for (const [key, document] of Object.entries(documentsForStorage)) {
          if (document && typeof document === 'object') {
            if (key === 'other') {
              const entries = normalizeOtherDocumentEntries(document).map((entry) => ({
                ...entry,
                number: ''
              }));
              documentsForStorage[key] = {
                ...document,
                entries,
                description: entries.map((entry) => entry.description).filter(Boolean).join(', '),
                number: ''
              };
            } else {
              documentsForStorage[key] = { ...document, number: '' };
            }
          }
        }
      } catch {
        return Response.json({
          success: false,
          message: 'Invalid related document data'
        }, { status: 400 });
      }
    }

    // PA doesn't need permit number upfront (assigned by PTWC later)
    if (user.role === 'PTWC' || user.role === 'ADMIN') {
      if (!permitNumber || permitNumber.trim() === '') {
        return Response.json({
          success: false,
          message: 'Permit number is required for PTWC'
        }, { status: 400 });
      }
      // Check if permit number already exists
      const existingPermit = await prisma.permitPlanning.findFirst({
        where: { permitNumber: permitNumber.trim() }
      });
      if (existingPermit) {
        return Response.json({
          success: false,
          message: 'Permit number already exists. Please use a different permit number.'
        }, { status: 400 });
      }
    } else if (user.role === 'PA' && permitNumber && permitNumber.trim() !== '') {
      const existingPermit = await prisma.permitPlanning.findFirst({
        where: { permitNumber: permitNumber.trim() }
      });
      if (existingPermit) {
        return Response.json({
          success: false,
          message: 'Permit number already exists. Please use a different permit number.'
        }, { status: 400 });
      }
    }

    // Parse coordinates if provided
    let coordinatesData = null;
    if (coordinates) {
      try {
        if (typeof coordinates === 'string') {
          // Handle different coordinate formats
          if (coordinates.includes(';')) {
            const [x, y] = coordinates.split(';');
            coordinatesData = JSON.stringify({ x: parseFloat(x), y: parseFloat(y) });
          } else if (coordinates.includes(',')) {
            const [x, y] = coordinates.split(',');
            coordinatesData = JSON.stringify({ x: parseFloat(x), y: parseFloat(y) });
          } else {
            coordinatesData = coordinates;
          }
        } else {
          coordinatesData = JSON.stringify(coordinates);
        }
      } catch (error) {
        coordinatesData = String(coordinates);
      }
    }

    // Buat permit planning baru
    const permit = await prisma.$transaction(async (tx) => {
      const created = await tx.permitPlanning.create({
        data: {
          permitNumber: user.role === 'PA' ? null : permitNumber.trim(),
          workDescription: workDescription.trim(),
          workLocation: (workLocation && String(workLocation).trim()) || zone,
          areaName: areaName || 'ORF',
          coordinates: coordinatesData,
          zone: zone || null,
          workType: workType || null,
          riskLevel: riskLevel || 'LOW',
          workShift: assignedWorkShift,
          startDate: parsedStartDate,
          endDate: parsedEndDate,
          performingAuthority: performingAuthority || null,
          company: company || null,
          areaAuthority: areaAuthority || null,
          siteControllerName: siteControllerName || null,
          safetyMeasures: safetyMeasures || null,
          relatedDocuments: documentsForStorage ? JSON.stringify(documentsForStorage) : null,
          equipmentIdentity: equipmentIdentity || null,
          simpleIsolation: simpleIsolation || false,
          sanctionToTest: sanctionToTest || false,
          gasMeasurement: gasMeasurement ? JSON.stringify(gasMeasurement) : null,
          status: 'DRAFT',
          lifecycleStatus: 'DRAFT',
          shiftOperationalStatus: 'NOT_OPENED',
          workProgress: 'New Permit',
          workProgressStatus: 'NEW_PERMIT',
          progressPercentage: 0,
          userId: user.id,
        },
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

      await recordStatusHistory(tx, {
        permitId: created.id,
        category: 'LIFECYCLE',
        toStatus: 'DRAFT',
        reason: 'Permit created',
        actorId: user.id,
      });
      await recordStatusHistory(tx, {
        permitId: created.id,
        category: 'WORK_PROGRESS',
        toStatus: 'NEW_PERMIT',
        reason: 'Initial work progress state',
        actorId: user.id,
      });
      return created;
    });
    
    return Response.json({
      success: true,
      message: 'Permit planning created successfully',
      data: permit
    }, { status: 201 });
  } catch (error) {
    console.error('Error creating permit planning:', error);
    
    return Response.json({
      success: false,
      message: 'Failed to create permit planning'
    }, { status: 500 });
  }
}
