import { prisma } from '@/lib/prisma';
import { badRequest, parseId, requireApiUser, validateCsrf } from '@/lib/apiSecurity';
import { OperationalError, openPermit } from '@/lib/operationalShiftService';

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
    if (body.formalPtwRequirementsConfirmed !== true) {
      return badRequest('Konfirmasi persyaratan pembukaan PTW formal wajib dicentang.');
    }
    const permit = await openPermit(prisma, {
      permitId,
      actor: auth.user,
      formalPtwRequirementsConfirmed: true,
      expectedStatus: body.expectedStatus,
      remarks: typeof body.remarks === 'string' ? body.remarks : '',
    });
    return Response.json({ success: true, message: 'Permit berhasil dibuka.', data: permit });
  } catch (error) {
    if (error instanceof OperationalError) {
      return Response.json({ success: false, message: error.message }, { status: error.status });
    }
    console.error('Error opening permit:', error);
    return Response.json({ success: false, message: 'Gagal membuka permit.' }, { status: 500 });
  }
}
