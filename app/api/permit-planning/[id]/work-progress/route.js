import { prisma } from '@/lib/prisma';
import { badRequest, canChangeWorkProgress, conflict, forbidden, notFound, parseId, requireApiUser, validateCsrf } from '@/lib/apiSecurity';
import { LifecycleError, updateWorkProgress } from '@/lib/permitLifecycleService';
import { ProgressError, recordPermitProgress } from '@/lib/permitProgressService';

const ALLOWED_WORK_PROGRESS = [
  'New Permit',
  'In Progress',
  'Suspend',
  'Completed',
];

// PATCH - Update work progress permit oleh PTWC (atau ADMIN) selama permit aktif dan belum Completed
export async function PATCH(request, { params }) {
  try {
    const csrfError = validateCsrf(request);
    if (csrfError) return csrfError;

    const auth = await requireApiUser(request, ['PTWC', 'ADMIN']);
    if (auth.response) return auth.response;
    const user = auth.user;

    const { id } = await params;
    const permitId = parseId(id);
    if (!permitId) {
      return badRequest('ID permit tidak valid.');
    }

    const body = await request.json();
    const workProgress = typeof body.workProgress === 'string' ? body.workProgress.trim() : '';

    if (!ALLOWED_WORK_PROGRESS.includes(workProgress)) {
      return Response.json(
        {
          success: false,
          message: `Nilai work progress tidak valid. Pilihan: ${ALLOWED_WORK_PROGRESS.join(', ')}`,
        },
        { status: 400 }
      );
    }

    const progressPercentage = body.progressPercentage === undefined
      ? undefined
      : Number(body.progressPercentage);
    if (progressPercentage !== undefined && (!Number.isInteger(progressPercentage) || progressPercentage < 0 || progressPercentage > 100)) {
      return badRequest('Progress percentage harus berupa bilangan bulat 0–100.');
    }

    const existingPermit = await prisma.permitPlanning.findUnique({
      where: { id: permitId },
      select: {
        id: true,
        userId: true,
        ptwcAssignedBy: true,
        status: true,
        lifecycleStatus: true,
        workShift: true,
        workProgress: true,
        workProgressStatus: true,
        progressPercentage: true,
        currentOperationalShiftId: true,
        user: { select: { role: true } },
      },
    });

    if (!existingPermit) {
      return notFound('Permit tidak ditemukan.');
    }
    if (!canChangeWorkProgress(user, existingPermit)) {
      return forbidden('Work progress tidak dapat diupdate pada permit ini.');
    }

    if (existingPermit.workShift) {
      if (user.role !== 'PTWC' || (existingPermit.userId !== user.id && existingPermit.ptwcAssignedBy !== user.id)) {
        return forbidden('Hanya PTWC penanggung jawab yang dapat memperbarui progress operasional.');
      }
      if (workProgress === 'Suspend') {
        return badRequest('Gunakan penutupan sementara shift dengan keterangan wajib.');
      }
      const percentage = workProgress === 'Completed'
        ? 100
        : workProgress === 'New Permit'
          ? 0
          : (progressPercentage ?? existingPermit.progressPercentage ?? 0);
      const operationalShiftId = body.operationalShiftId == null
        ? existingPermit.currentOperationalShiftId
        : parseId(String(body.operationalShiftId));
      if (body.operationalShiftId != null && !operationalShiftId) return badRequest('Operational shift ID tidak valid.');
      try {
        const result = await recordPermitProgress(prisma, {
          permitId,
          actor: user,
          percentage,
          remarks: typeof body.remarks === 'string' && body.remarks.trim()
            ? body.remarks.trim()
            : `Work progress diubah ke ${workProgress}`,
          operationalShiftId,
        });
        return Response.json({
          success: true,
          message: result.completionRequired
            ? 'Progress 100% tersimpan. Konfirmasi penutupan permanen diperlukan.'
            : 'Work progress berhasil diperbarui.',
          data: result.permit,
          completionRequired: result.completionRequired,
        });
      } catch (error) {
        if (error instanceof ProgressError) {
          return Response.json({ success: false, message: error.message }, { status: error.status });
        }
        throw error;
      }
    }

    const result = await updateWorkProgress(prisma, {
      permitId,
      actorId: user.id,
      workProgress,
      progressPercentage,
    });
    if (result.error === 'NOT_FOUND') return notFound('Permit tidak ditemukan.');
    if (result.error === 'NOT_ACTIVE' || result.error === 'ALREADY_COMPLETED') {
      return conflict('Work progress hanya dapat diperbarui pada permit Active dan belum Completed.');
    }
    if (result.conflict) return conflict('Work progress sudah Completed atau permit berubah. Refresh data.');

    return Response.json({
      success: true,
      message: 'Work progress berhasil diperbarui.',
      data: result.permit,
    });
  } catch (error) {
    if (error instanceof LifecycleError) {
      return Response.json({ success: false, message: error.message }, { status: error.status });
    }
    if (error instanceof ProgressError) {
      return Response.json({ success: false, message: error.message }, { status: error.status });
    }
    console.error('Error updating work progress:', error);
    return Response.json(
      {
        success: false,
        message: 'Gagal memperbarui work progress.',
      },
      { status: 500 }
    );
  }
}
