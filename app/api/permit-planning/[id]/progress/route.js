import { prisma } from '@/lib/prisma';
import { badRequest, parseId, requireApiUser, validateCsrf } from '@/lib/apiSecurity';
import { ProgressError, recordPermitProgress } from '@/lib/permitProgressService';

export const runtime = 'nodejs';

export async function PATCH(request, { params }) {
  try {
    const csrfError = validateCsrf(request);
    if (csrfError) return csrfError;
    const auth = await requireApiUser(request, ['PTWC']);
    if (auth.response) return auth.response;
    const { id } = await params;
    const permitId = parseId(id);
    if (!permitId) return badRequest('ID permit tidak valid.');
    const body = await request.json();
    const percentage = Number(body.percentage ?? body.progressPercentage);
    const remarks = typeof body.remarks === 'string' ? body.remarks.trim() : '';
    const operationalShiftId = body.operationalShiftId == null ? null : parseId(String(body.operationalShiftId));
    if (body.operationalShiftId != null && !operationalShiftId) return badRequest('Operational shift ID tidak valid.');
    const result = await recordPermitProgress(prisma, {
      permitId,
      actor: auth.user,
      percentage,
      remarks,
      operationalShiftId,
    });
    return Response.json({
      success: true,
      message: result.completionRequired
        ? 'Progress 100% tersimpan. Konfirmasi penutupan permanen diperlukan.'
        : 'Progress kumulatif berhasil disimpan.',
      data: result,
    });
  } catch (error) {
    if (error instanceof ProgressError) {
      return Response.json({ success: false, message: error.message }, { status: error.status });
    }
    console.error('Error recording permit progress:', error);
    return Response.json({ success: false, message: 'Gagal menyimpan progress.' }, { status: 500 });
  }
}
