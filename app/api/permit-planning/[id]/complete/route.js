import { prisma } from '@/lib/prisma';
import { badRequest, conflict, notFound, parseId, requireApiUser, validateCsrf } from '@/lib/apiSecurity';
import { confirmPermitCompletion } from '@/lib/permitLifecycleService';

export const runtime = 'nodejs';

export async function POST(request, { params }) {
  try {
    const csrfError = validateCsrf(request);
    if (csrfError) return csrfError;
    const auth = await requireApiUser(request, ['PTWC']);
    if (auth.response) return auth.response;
    const { id } = await params;
    const permitId = parseId(id);
    if (!permitId) return badRequest('ID permit tidak valid.');
    const body = await request.json();
    if (body.confirmCompletion !== true) return badRequest('Konfirmasi penutupan permanen wajib diberikan.');
    const result = await confirmPermitCompletion(prisma, { permitId, actor: auth.user, requireOpenShift: true });
    if (result.error === 'NOT_FOUND') return notFound('Permit tidak ditemukan.');
    if (result.error === 'PERMIT_ACCESS_DENIED') {
      return Response.json({ success: false, message: 'Anda tidak diizinkan menutup permit ini.' }, { status: 403 });
    }
    if (result.error) return conflict(result.error);
    if (result.conflict) return conflict('Permit berubah sebelum konfirmasi penutupan. Refresh data.');
    return Response.json({
      success: true,
      message: 'Progress 100% dikonfirmasi dan permit ditutup permanen.',
      data: result.permit,
    });
  } catch (error) {
    console.error('Error confirming permit completion:', error);
    return Response.json({ success: false, message: 'Gagal mengonfirmasi penutupan permit.' }, { status: 500 });
  }
}
