import { prisma } from '@/lib/prisma';
import { badRequest, permitScopeWhere, requireApiUser } from '@/lib/apiSecurity';
import { runPermitScheduler } from '@/lib/operationalShiftService';

const OPERATIONAL_CATEGORIES = {
  OPEN: 'open',
  TEMPORARILY_CLOSED: 'temporarilyClosed',
  AWAITING_OPENING: 'awaitingOpening',
  AWAITING_REISSUANCE: 'awaitingReissuance',
  NOT_APPLICABLE: 'notApplicable',
};

function operationalCategory(permit) {
  if (permit.lifecycleVerificationRequired) return 'verificationRequired';
  return OPERATIONAL_CATEGORIES[permit.shiftOperationalStatus] || 'verificationRequired';
}

function countBy(values, keyFn) {
  return values.reduce((result, value) => {
    const key = keyFn(value);
    result[key] = (result[key] || 0) + 1;
    return result;
  }, {});
}

function buildMonitoring(permits, complianceRecords, at) {
  const active = permits.filter((permit) => permit.lifecycleStatus === 'ACTIVE');
  const operational = {
    open: 0,
    temporarilyClosed: 0,
    awaitingOpening: 0,
    awaitingReissuance: 0,
    notApplicable: 0,
    verificationRequired: 0,
  };
  for (const permit of active) operational[operationalCategory(permit)] += 1;

  const shiftSummary = (shiftType) => {
    const summary = { total: 0, open: 0, temporarilyClosed: 0, awaitingOpening: 0, awaitingReissuance: 0, notApplicable: 0, verificationRequired: 0 };
    for (const permit of active.filter((item) => item.workShift === shiftType)) {
      summary.total += 1;
      summary[operationalCategory(permit)] += 1;
    }
    return summary;
  };

  const compliance = countBy(complianceRecords, (record) => record.status || 'NOT_RECORDED');
  const alerts = [];
  for (const permit of active) {
    const category = operationalCategory(permit);
    const base = { permitId: permit.id, permitNumber: permit.permitNumber || `#${permit.id}`, location: permit.workLocation || permit.areaName || '—' };
    if (category === 'verificationRequired') {
      alerts.push({ ...base, type: 'VERIFICATION_REQUIRED', severity: 'critical', title: 'Verifikasi diperlukan', message: permit.lifecycleVerificationReason || 'Status operasional belum dapat direkonsiliasi.' });
    } else if (category === 'awaitingOpening') {
      alerts.push({ ...base, type: 'AWAITING_OPENING', severity: 'warning', title: 'Menunggu pembukaan PTW', message: 'Permit Active belum memiliki konfirmasi pembukaan PTWC.' });
    } else if (category === 'awaitingReissuance') {
      alerts.push({ ...base, type: 'AWAITING_REISSUANCE', severity: 'warning', title: 'Menunggu re-issuance', message: 'Shift baru dimulai dan memerlukan konfirmasi PTWC.' });
    } else if (category === 'temporarilyClosed') {
      alerts.push({ ...base, type: 'TEMPORARILY_CLOSED', severity: 'info', title: 'Ditutup sementara', message: 'Pekerjaan tidak berstatus Open.' });
    }
    if (category === 'open' && permit.currentOperationalShift?.compliance?.status === 'MISSED') {
      alerts.push({ ...base, type: 'MISSING_PROGRESS_UPDATE', severity: 'critical', title: 'Progress shift belum tercatat', message: 'Rekaman compliance tetap dipertahankan meskipun pelaporan terlambat.' });
    }
    if (permit.approvedValidityEnd && permit.approvedValidityEnd.getTime() - at.getTime() <= 2 * 60 * 60 * 1000) {
      alerts.push({ ...base, type: 'APPROACHING_EXPIRATION', severity: 'warning', title: 'Mendekati kedaluwarsa', message: `Approved validity berakhir ${permit.approvedValidityEnd.toISOString()}.` });
    }
  }

  return {
    operational,
    reconciliation: {
      active: active.length,
      categorized: Object.values(operational).reduce((sum, value) => sum + value, 0),
      balanced: Object.values(operational).reduce((sum, value) => sum + value, 0) === active.length,
    },
    shiftSummary: { DAY: shiftSummary('DAY'), NIGHT: shiftSummary('NIGHT') },
    analytics: {
      workTypes: countBy(permits, (permit) => permit.workType || 'UNKNOWN'),
      areas: countBy(permits, (permit) => permit.areaName || 'UNKNOWN'),
      activeAreas: countBy(active, (permit) => permit.areaName || 'UNKNOWN'),
      compliance,
      averageActiveProgress: active.length
        ? Math.round(active.reduce((sum, permit) => sum + Number(permit.progressPercentage || 0), 0) / active.length)
        : 0,
    },
    alerts,
  };
}

export async function GET(request) {
  try {
    const auth = await requireApiUser(request, ['ADMIN', 'PTWC', 'PA', 'AA', 'SC']);
    if (auth.response) return auth.response;

    await runPermitScheduler(prisma);
    const permits = await prisma.permitPlanning.findMany({
      where: permitScopeWhere(auth.user),
      include: {
        user: { select: { id: true, name: true, email: true, role: true } },
        aaApprover: { select: { id: true, name: true, email: true } },
        scApprover: { select: { id: true, name: true, email: true } },
        rejector: { select: { id: true, name: true, email: true } },
        currentOperationalShift: {
          select: {
            id: true,
            shiftDate: true,
            shiftType: true,
            compliance: { select: { status: true, reminderAt: true, dueAt: true } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
    const complianceRecords = permits.length
      ? await prisma.progressCompliance.findMany({
          where: { permitId: { in: permits.map((permit) => permit.id) } },
          select: { status: true },
        })
      : [];

    const stats = {
      total: permits.length,
      draft: permits.filter((permit) => permit.lifecycleStatus === 'DRAFT').length,
      pendingPTWC: permits.filter((permit) => permit.status === 'PENDING_PTWC').length,
      pendingAA: permits.filter((permit) => permit.status === 'PENDING_AA_APPROVAL').length,
      pendingSC: permits.filter((permit) => permit.status === 'PENDING_SC_APPROVAL').length,
      pendingApproval: permits.filter((permit) => permit.lifecycleStatus === 'PENDING_APPROVAL').length,
      fullyApproved: permits.filter((permit) => permit.lifecycleStatus === 'APPROVED').length,
      allApproved: permits.filter((permit) => ['AA_APPROVED', 'FULLY_APPROVED'].includes(permit.status)).length,
      active: permits.filter((permit) => permit.lifecycleStatus === 'ACTIVE').length,
      closed: permits.filter((permit) => permit.lifecycleStatus === 'CLOSED').length,
      expired: permits.filter((permit) => permit.lifecycleStatus === 'EXPIRED').length,
      cancelled: permits.filter((permit) => permit.lifecycleStatus === 'CANCELLED').length,
      rejected: permits.filter((permit) => permit.lifecycleStatus === 'REJECTED').length,
    };
    const titles = {
      PTWC: 'PTWC Dashboard - My Permits and PA Requests',
      PA: 'PA Dashboard - My Permits',
      AA: 'AA Dashboard - Approval and Read-only Monitoring',
      SC: 'SC Dashboard - Approval and Read-only Monitoring',
      ADMIN: 'Admin Dashboard - All Permits',
    };

    return Response.json({
      success: true,
      data: {
        permits,
        stats,
        role: auth.user.role,
        title: titles[auth.user.role],
        monitoring: buildMonitoring(permits, complianceRecords, new Date()),
        serverTime: new Date().toISOString(),
      },
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('Error fetching dashboard data:', error);
    return Response.json({ success: false, message: 'Failed to fetch dashboard data' }, { status: 500 });
  }
}
