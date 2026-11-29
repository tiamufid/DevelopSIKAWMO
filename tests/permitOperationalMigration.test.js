import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migrationRoot = path.join(root, 'prisma', 'migrations');
const operationalMigration = '20261129110000_shift_operational_management';
const migrations = (await readdir(migrationRoot, { withFileTypes: true }))
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();

async function apply(db, name) {
  const sql = await readFile(path.join(migrationRoot, name, 'migration.sql'), 'utf8');
  await db.exec(sql);
}

test('operational migration preserves legacy records and rollback removes only new structures', async () => {
  const db = await PGlite.create();
  try {
    for (const name of migrations.filter((entry) => entry < operationalMigration)) await apply(db, name);

    await db.exec(`
      INSERT INTO "public"."users" ("name", "email", "password", "role", "updated_at")
      VALUES ('Operational Migration PTWC', 'operational-migration@example.test', 'not-a-login-hash', 'PTWC', CURRENT_TIMESTAMP);

      INSERT INTO "public"."permit_planning" (
        "permit_number", "work_description", "work_location", "start_date", "end_date",
        "status", "lifecycle_status", "shift_operational_status", "work_progress",
        "work_progress_status", "progress_percentage", "user_id", "updated_at"
      ) VALUES
        ('OM-ACTIVE', 'Legacy active permit', 'ORF', NOW() - INTERVAL '1 day', NOW() + INTERVAL '1 day',
         'ACTIVE', 'ACTIVE', 'NOT_OPENED', 'In Progress', 'IN_PROGRESS', 25, 1, CURRENT_TIMESTAMP),
        ('OM-APPROVED', 'Legacy approved permit', 'ORF', NOW() + INTERVAL '1 day', NOW() + INTERVAL '2 days',
         'FULLY_APPROVED', 'APPROVED', NULL, 'New Permit', 'NEW_PERMIT', 0, 1, CURRENT_TIMESTAMP),
        ('OM-DRAFT', 'Legacy draft permit', 'ORF', NOW() + INTERVAL '1 day', NOW() + INTERVAL '2 days',
         'DRAFT', 'DRAFT', NULL, NULL, NULL, NULL, 1, CURRENT_TIMESTAMP);
    `);

    const historyBefore = await db.query(`SELECT COUNT(*)::int AS count FROM public.permit_status_history`);

    await apply(db, operationalMigration);

    const permits = await db.query(`
      SELECT permit_number, lifecycle_status::text, shift_operational_status::text,
             work_shift::text, progress_percentage, lifecycle_verification_reason
      FROM public.permit_planning ORDER BY permit_number
    `);
    const byNumber = Object.fromEntries(permits.rows.map((row) => [row.permit_number, row]));

    assert.equal(byNumber['OM-ACTIVE'].lifecycle_status, 'ACTIVE');
    assert.equal(byNumber['OM-ACTIVE'].shift_operational_status, 'NOT_OPENED');
    assert.equal(byNumber['OM-ACTIVE'].work_shift, null);
    assert.equal(byNumber['OM-ACTIVE'].progress_percentage, 25);
    assert.match(byNumber['OM-ACTIVE'].lifecycle_verification_reason, /MISSING_WORK_SHIFT/);
    assert.match(byNumber['OM-APPROVED'].lifecycle_verification_reason, /MISSING_WORK_SHIFT/);
    assert.equal(byNumber['OM-DRAFT'].work_shift, null);

    const config = await db.query(`SELECT day_shift_enabled, night_shift_enabled, reminder_lead_minutes FROM public.operational_configuration WHERE id = 1`);
    assert.deepEqual(config.rows, [{ day_shift_enabled: false, night_shift_enabled: false, reminder_lead_minutes: 60 }]);

    for (const table of ['operational_shifts', 'operational_sessions', 'progress_updates', 'progress_compliance', 'notifications']) {
      const count = await db.query(`SELECT COUNT(*)::int AS count FROM public.${table}`);
      assert.equal(count.rows[0].count, 0);
    }
    const historyAfter = await db.query(`SELECT COUNT(*)::int AS count FROM public.permit_status_history`);
    assert.equal(historyAfter.rows[0].count, historyBefore.rows[0].count);

    const rollback = await readFile(path.join(migrationRoot, operationalMigration, 'rollback.sql'), 'utf8');
    await db.exec(rollback);

    const remaining = await db.query(`SELECT COUNT(*)::int AS count FROM public.permit_planning`);
    assert.equal(remaining.rows[0].count, 3);
    const columns = await db.query(`SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'permit_planning'`);
    assert.equal(columns.rows.some((row) => row.column_name === 'work_shift'), false);
    assert.equal(columns.rows.some((row) => row.column_name === 'current_operational_shift_id'), false);
    for (const table of ['operational_shifts', 'operational_sessions', 'progress_updates', 'progress_compliance', 'notifications', 'operational_configuration']) {
      const relation = await db.query(`SELECT to_regclass('public.${table}') AS name`);
      assert.equal(relation.rows[0].name, null);
    }
    const enumValues = await db.query(`SELECT enumlabel FROM pg_enum WHERE enumtypid = 'public.shift_operational_status'::regtype ORDER BY enumsortorder`);
    assert.ok(enumValues.rows.some((row) => row.enumlabel === 'AWAITING_OPENING'));
  } finally {
    await db.close();
  }
});
