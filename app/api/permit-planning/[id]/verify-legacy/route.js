import { prisma } from '@/lib/prisma';
import { badRequest, parseId, requireApiUser, validateCsrf } from '@/lib/apiSecurity';
import { OperationalError, verifyLegacyPermit } from '@/lib/operationalShiftService';

export async function POST(request, { params }) {
  try {
    const csrfError = validateCsrf(request);
    if (csrfError) return csrfError;
    const auth = await requireApiUser(request, ['ADMIN', 'PTWC']);
    if (auth.response) return auth.response;
    const permitId = parseId((await params).id);
    if (!permitId) return badRequest('ID permit tidak valid.');
    const { workShift, remarks, recordsReviewed, documentReference, neverOpened,
      approvedValidityStart, approvedValidityEnd, progressPercentage, historicalEvidence } = await request.json();
    if (recordsReviewed !== true) return badRequest('Konfirmasi pemeriksaan dokumen wajib diisi.');
    const data = await verifyLegacyPermit(prisma, {
      permitId, actor: auth.user, workShift, remarks, documentReference, neverOpened,
      approvedValidityStart, approvedValidityEnd, progressPercentage, historicalEvidence,
    });
    return Response.json({
      success: true,
      message: data.cleared ? 'Verifikasi administratif selesai.' : 'Hasil pemeriksaan tersimpan. Permit masih memerlukan verifikasi.',
      data,
    });
  } catch (error) {
    if (error instanceof OperationalError) {
      return Response.json({ success: false, message: error.message }, { status: error.status });
    }
    console.error('Error verifying legacy permit:', error);
    return Response.json({ success: false, message: 'Gagal menyimpan verifikasi administratif.' }, { status: 500 });
  }
}
