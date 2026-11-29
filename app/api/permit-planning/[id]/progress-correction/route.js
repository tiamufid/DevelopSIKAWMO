import { prisma } from '@/lib/prisma';
import { badRequest, parseId, requireApiUser, validateCsrf } from '@/lib/apiSecurity';
import { ProgressError, correctPermitProgress } from '@/lib/permitProgressService';

export const runtime = 'nodejs';

export async function POST(request, { params }) {
  try {
    const csrfError = validateCsrf(request);
    if (csrfError) return csrfError;
    const auth = await requireApiUser(request, ['ADMIN']);
    if (auth.response) return auth.response;
    const { id } = await params;
    const permitId = parseId(id);
    if (!permitId) return badRequest('ID permit tidak valid.');
    const body = await request.json();
    const correctionOfId = parseId(String(body.correctionOfId ?? ''));
    if (!correctionOfId) return badRequest('Referensi progress update wajib dipilih.');
    const result = await correctPermitProgress(prisma, {
      permitId,
      actor: auth.user,
      percentage: Number(body.percentage),
      correctionOfId,
      reason: typeof body.reason === 'string' ? body.reason.trim() : '',
    });
    return Response.json({
      success: true,
      message: 'Koreksi progress Admin tersimpan dengan audit terpisah.',
      data: result,
    });
  } catch (error) {
    if (error instanceof ProgressError) {
      return Response.json({ success: false, message: error.message }, { status: error.status });
    }
    console.error('Error correcting permit progress:', error);
    return Response.json({ success: false, message: 'Gagal menyimpan koreksi progress.' }, { status: 500 });
  }
}
