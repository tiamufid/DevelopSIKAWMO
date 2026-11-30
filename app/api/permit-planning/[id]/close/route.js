import { prisma } from '@/lib/prisma';
import { badRequest, parseId, requireApiUser, validateCsrf } from '@/lib/apiSecurity';
import { OperationalError, closeCurrentShift } from '@/lib/operationalShiftService';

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
    if (body.confirmed !== true) return badRequest('Konfirmasi penutupan shift wajib diberikan.');
    const remarks = typeof body.remarks === 'string' ? body.remarks.trim() : '';
    if (!remarks) return badRequest('Keterangan penutupan sementara wajib diisi.');
    const operationalSessionId = body.operationalSessionId == null ? null : parseId(String(body.operationalSessionId));
    if (body.operationalSessionId != null && !operationalSessionId) return badRequest('Operational session ID tidak valid.');
    const permit = await closeCurrentShift(prisma, { permitId, actor: auth.user, remarks, operationalSessionId });
    return Response.json({ success: true, message: 'Shift berhasil ditutup sementara.', data: permit });
  } catch (error) {
    if (error instanceof OperationalError) {
      return Response.json({ success: false, message: error.message }, { status: error.status });
    }
    console.error('Error closing current shift:', error);
    return Response.json({ success: false, message: 'Gagal menutup shift.' }, { status: 500 });
  }
}
