import { timingSafeEqual } from 'node:crypto';
import { prisma } from '@/lib/prisma';
import { runPermitScheduler } from '@/lib/operationalShiftService';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

function hasValidCronSecret(request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 32) return false;
  const authorization = request.headers.get('authorization') || '';
  const expected = Buffer.from(`Bearer ${secret}`);
  const actual = Buffer.from(authorization);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export async function GET(request) {
  if (!hasValidCronSecret(request)) {
    return Response.json(
      { success: false, message: 'Unauthorized scheduler request' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  try {
    const result = await runPermitScheduler(prisma);
    return Response.json(
      { success: true, data: { ...result.lifecycle, ...result.operational, lifecycle: result.lifecycle, operational: result.operational, executedAt: new Date().toISOString() } },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error) {
    console.error('Error running permit lifecycle scheduler:', error);
    return Response.json(
      { success: false, message: 'Failed to run permit lifecycle scheduler' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
