import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migrationRoot = path.join(root, 'prisma', 'migrations');
const baselineName = '20261129000000_baseline_work_progress';

const migrationDirs = (await readdir(migrationRoot, { withFileTypes: true }))
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();

assert(migrationDirs.includes(baselineName), 'Baseline migration tidak ditemukan.');

async function applyMigration(db, name) {
  const sql = await readFile(path.join(migrationRoot, name, 'migration.sql'), 'utf8');
  await db.exec(sql);
}

async function applyMigrations(db, names) {
  for (const name of names) await applyMigration(db, name);
}

async function assertWorkProgressColumn(db) {
  const result = await db.query(
    `SELECT data_type, character_maximum_length
       FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'permit_planning'
        AND column_name = 'work_progress'`
  );
  assert.equal(result.rows.length, 1, 'Kolom work_progress harus tersedia.');
  assert.equal(result.rows[0].data_type, 'character varying');
  assert.equal(Number(result.rows[0].character_maximum_length), 100);
}

async function testCleanMigrations() {
  const db = await PGlite.create();
  try {
    await applyMigrations(db, migrationDirs);
    await assertWorkProgressColumn(db);
  } finally {
    await db.close();
  }
}

async function testDriftedDatabase() {
  const db = await PGlite.create();
  try {
    await applyMigrations(db, migrationDirs.filter((name) => name !== baselineName));
    await db.exec(
      `ALTER TABLE "public"."permit_planning" ADD COLUMN IF NOT EXISTS "work_progress" VARCHAR(100);`
    );
    await applyMigration(db, baselineName);
    await assertWorkProgressColumn(db);
  } finally {
    await db.close();
  }
}

async function latestBackup() {
  const files = (await readdir(path.join(root, 'backups')))
    .filter((file) => file.endsWith('.sql'))
    .sort();
  assert(files.length > 0, 'Backup SQL belum tersedia.');
  return files.at(-1);
}

async function testBackupRestore() {
  const sqlFile = await latestBackup();
  const sqlPath = path.join(root, 'backups', sqlFile);
  const manifestPath = path.join(root, 'backups', sqlFile.replace(/\.sql$/, '.json'));
  const sql = await readFile(sqlPath, 'utf8');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const checksum = createHash('sha256').update(sql).digest('hex');

  assert.equal(checksum, manifest.sqlSha256, 'Checksum backup tidak cocok.');

  const db = await PGlite.create();
  try {
    await applyMigrations(db, migrationDirs);
    await db.exec(sql);

    for (const [table, expected] of Object.entries(manifest.tables)) {
      const result = await db.query(
        `SELECT COUNT(*)::int AS count FROM "public"."${table}"`
      );
      assert.equal(
        Number(result.rows[0].count),
        expected.rowCount,
        `Jumlah baris ${table} tidak cocok setelah restore.`
      );
    }

    for (const [table, expected] of Object.entries(manifest.sequences)) {
      const result = await db.query(
        `SELECT last_value::text AS last_value, is_called FROM "public"."${table}_id_seq"`
      );
      assert.equal(result.rows[0].last_value, expected.lastValue);
      assert.equal(result.rows[0].is_called, expected.isCalled);
    }
  } finally {
    await db.close();
  }

  return { file: sqlFile, sha256: checksum, rowCounts: Object.fromEntries(
    Object.entries(manifest.tables).map(([table, value]) => [table, value.rowCount])
  ) };
}

const clean = await testCleanMigrations();
const drifted = await testDriftedDatabase();
const restored = await testBackupRestore();

console.log(JSON.stringify({
  cleanMigrations: clean ? 'passed' : 'passed',
  driftedDatabase: drifted ? 'passed' : 'passed',
  backupRestore: restored,
}, null, 2));
