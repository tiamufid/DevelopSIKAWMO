import { PrismaClient } from '@prisma/client';
import { runPermitScheduler } from '../lib/operationalShiftService.js';

const prisma = new PrismaClient();

try {
  const result = await runPermitScheduler(prisma);
  console.log(JSON.stringify({ success: true, data: { ...result.lifecycle, ...result.operational, lifecycle: result.lifecycle, operational: result.operational } }, null, 2));
} catch (error) {
  console.error('Lifecycle scheduler failed:', error);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
