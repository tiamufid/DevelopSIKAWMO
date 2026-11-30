import { prisma } from '@/lib/prisma';
import { badRequest, requireApiUser, validateCsrf } from '@/lib/apiSecurity';
import { OperationalError, setOperationalConfiguration } from '@/lib/operationalShiftService';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request) {
  const auth = await requireApiUser(request);
  if (auth.response) return auth.response;
  const configuration = await prisma.operationalConfiguration.findUnique({ where: { id: 1 } });
  return Response.json({
    success: true,
    data: {
      ...(configuration || { id: 1, dayShiftEnabled: false, nightShiftEnabled: false, reminderLeadMinutes: 60, policyReference: null }),
      combinedShiftEnabled: false,
    },
  });
}

export async function PATCH(request) {
  try {
    const csrfError = validateCsrf(request);
    if (csrfError) return csrfError;
    const auth = await requireApiUser(request, ['ADMIN']);
    if (auth.response) return auth.response;
    const body = await request.json();
    if (body.combinedShiftEnabled !== undefined && body.combinedShiftEnabled !== false) {
      return badRequest('Kombinasi Day & Night Shift tidak tersedia.');
    }
    const configuration = await setOperationalConfiguration(prisma, {
      actorId: auth.user.id,
      dayShiftEnabled: body.dayShiftEnabled,
      nightShiftEnabled: body.nightShiftEnabled,
      reminderLeadMinutes: Number(body.reminderLeadMinutes),
      policyReference: body.policyReference,
    });
    return Response.json({ success: true, message: 'Konfigurasi operasional diperbarui.', data: { ...configuration, combinedShiftEnabled: false } });
  } catch (error) {
    if (error instanceof OperationalError) {
      return Response.json({ success: false, message: error.message }, { status: error.status });
    }
    console.error('Error updating operational configuration:', error);
    return Response.json({ success: false, message: 'Gagal memperbarui konfigurasi operasional.' }, { status: 500 });
  }
}
