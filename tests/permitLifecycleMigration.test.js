import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migrationRoot = path.join(root, 'prisma', 'migrations');
const lifecycleMigration = '20261129100000_core_permit_lifecycle';
const migrations = (await readdir(migrationRoot, { withFileTypes: true }))
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();

async function apply(db, name) {
  const sql = await readFile(path.join(migrationRoot, name, 'migration.sql'), 'utf8');
  await db.exec(sql);
}

test('lifecycle migration backfills without inventing history and rollback preserves records', async () => {
  const db = await PGlite.create();
  try {
    for (const name of migrations.filter((entry) => entry < lifecycleMigration)) await apply(db, name);

    await db.exec(`
      INSERT INTO "public"."users" ("name", "email", "password", "role", "updated_at")
      VALUES ('Migration PTWC', 'migration-ptwc@example.test', 'not-a-login-hash', 'PTWC', CURRENT_TIMESTAMP);

      INSERT INTO "public"."permit_planning"
        ("permit_number", "work_description", "work_location", "start_date", "end_date", "status", "work_progress", "user_id", "updated_at")
      VALUES
        ('M-ACTIVE-COMPLETED', 'Active completed anomaly', 'ORF', NOW() - INTERVAL '2 days', NOW() + INTERVAL '1 day', 'ACTIVE', 'Completed', 1, CURRENT_TIMESTAMP),
        ('M-ACTIVE-EXPIRED', 'Active past end anomaly', 'ORF', NOW() - INTERVAL '3 days', NOW() - INTERVAL '1 day', 'ACTIVE', 'In Progress', 1, CURRENT_TIMESTAMP),
        ('M-FULLY-APPROVED', 'Future approved permit', 'ORF', NOW() + INTERVAL '1 day', NOW() + INTERVAL '2 days', 'FULLY_APPROVED', NULL, 1, CURRENT_TIMESTAMP),
        ('M-COMPLETED', 'Legacy completed permit', 'ORF', NOW() - INTERVAL '5 days', NOW() - INTERVAL '4 days', 'COMPLETED', 'Completed', 1, CURRENT_TIMESTAMP),
        ('M-DRAFT', 'Draft without progress', 'ORF', NOW() + INTERVAL '1 day', NOW() + INTERVAL '2 days', 'DRAFT', NULL, 1, CURRENT_TIMESTAMP),
        ('M-PENDING-AA', 'Pending AA permit', 'ORF', NOW() + INTERVAL '1 day', NOW() + INTERVAL '2 days', 'PENDING_AA_APPROVAL', 'New Permit', 1, CURRENT_TIMESTAMP);
    `);

    await apply(db, lifecycleMigration);

    const permits = await db.query(`
      SELECT permit_number, status::text, lifecycle_status::text, work_progress_status::text,
             progress_percentage, approved_validity_start, approved_validity_end,
             activated_at, closed_at, expired_at, shift_operational_status::text,
             lifecycle_verification_required, lifecycle_verification_reason
      FROM public.permit_planning ORDER BY permit_number
    `);
    const byNumber = Object.fromEntries(permits.rows.map((row) => [row.permit_number, row]));

    assert.equal(byNumber['M-ACTIVE-COMPLETED'].lifecycle_status, 'ACTIVE');
    assert.equal(byNumber['M-ACTIVE-COMPLETED'].work_progress_status, 'COMPLETED');
    assert.equal(byNumber['M-ACTIVE-COMPLETED'].activated_at, null);
    assert.equal(byNumber['M-ACTIVE-COMPLETED'].approved_validity_start, null);
    assert.equal(byNumber['M-ACTIVE-COMPLETED'].lifecycle_verification_required, true);
    assert.match(byNumber['M-ACTIVE-COMPLETED'].lifecycle_verification_reason, /ACTIVE_WITH_COMPLETED_PROGRESS_REQUIRES_REVIEW/);
    assert.match(byNumber['M-ACTIVE-COMPLETED'].lifecycle_verification_reason, /MISSING_APPROVED_VALIDITY/);
    assert.match(byNumber['M-ACTIVE-COMPLETED'].lifecycle_verification_reason, /MISSING_SHIFT_ASSIGNMENT/);

    assert.equal(byNumber['M-ACTIVE-EXPIRED'].lifecycle_status, 'ACTIVE');
    assert.equal(byNumber['M-ACTIVE-EXPIRED'].expired_at, null);
    assert.match(byNumber['M-ACTIVE-EXPIRED'].lifecycle_verification_reason, /ACTIVE_PAST_PLANNED_END_REQUIRES_REVIEW/);
    assert.equal(byNumber['M-FULLY-APPROVED'].lifecycle_status, 'APPROVED');
    assert.equal(byNumber['M-FULLY-APPROVED'].approved_validity_end, null);
    assert.equal(byNumber['M-COMPLETED'].lifecycle_status, 'CLOSED');
    assert.equal(byNumber['M-COMPLETED'].closed_at, null);
    assert.match(byNumber['M-COMPLETED'].lifecycle_verification_reason, /MISSING_CLOSURE_TIMESTAMP/);
    assert.equal(byNumber['M-DRAFT'].lifecycle_status, 'DRAFT');
    assert.equal(byNumber['M-DRAFT'].work_progress_status, null);
    assert.match(byNumber['M-DRAFT'].lifecycle_verification_reason, /MISSING_HISTORICAL_PROGRESS/);
    assert.equal(byNumber['M-PENDING-AA'].lifecycle_status, 'PENDING_APPROVAL');

    for (const row of permits.rows) {
      assert.equal(row.progress_percentage, null);
      assert.equal(row.shift_operational_status, null);
    }

    const history = await db.query(`SELECT source::text, category::text, COUNT(*)::int AS count FROM public.permit_status_history GROUP BY source, category`);
    assert.deepEqual(history.rows, [{ source: 'MIGRATION', category: 'LIFECYCLE', count: 6 }]);

    const rollback = await readFile(path.join(migrationRoot, lifecycleMigration, 'rollback.sql'), 'utf8');
    await db.exec(rollback);

    const remaining = await db.query(`SELECT COUNT(*)::int AS count FROM public.permit_planning`);
    assert.equal(remaining.rows[0].count, 6);
    const columns = await db.query(`SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'permit_planning'`);
    assert.equal(columns.rows.some((row) => row.column_name === 'lifecycle_status'), false);
    assert.equal(columns.rows.some((row) => row.column_name === 'work_progress'), true);
    const historyTable = await db.query(`SELECT to_regclass('public.permit_status_history') AS name`);
    assert.equal(historyTable.rows[0].name, null);
    const types = await db.query(`SELECT typname FROM pg_type WHERE typnamespace = 'public'::regnamespace AND typname LIKE '%lifecycle%'`);
    assert.equal(types.rows.length, 0);
    const legacyEnum = await db.query(`SELECT enumlabel FROM pg_enum WHERE enumtypid = 'public.permit_status'::regtype ORDER BY enumsortorder`);
    assert.equal(legacyEnum.rows.some((row) => row.enumlabel === 'CLOSED'), true);
    assert.equal(legacyEnum.rows.some((row) => row.enumlabel === 'EXPIRED'), true);
  } finally {
    await db.close();
  }
});
