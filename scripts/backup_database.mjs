import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '@prisma/client';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const backupDir = path.join(root, 'backups');
const tables = ['users', 'goals', 'organization_structure', 'permit_planning'];
const prisma = new PrismaClient();

function quoteLiteral(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

function sqlLiteral(value) {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'number') return String(value);
  if (value instanceof Date) {
    return quoteLiteral(value.toISOString().slice(0, 23).replace('T', ' '));
  }
  if (typeof value === 'object') return quoteLiteral(JSON.stringify(value));
  return quoteLiteral(value);
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

async function getColumns(table) {
  const rows = await prisma.$queryRawUnsafe(
    `SELECT column_name
       FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = $1
      ORDER BY ordinal_position`,
    table
  );
  return rows.map((row) => row.column_name);
}

async function getSequenceState(table) {
  const rows = await prisma.$queryRawUnsafe(
    `SELECT pg_get_serial_sequence('public.${table}', 'id') AS sequence_name`
  );
  const sequenceName = rows[0]?.sequence_name;
  if (!sequenceName) return null;

  const state = await prisma.$queryRawUnsafe(
    `SELECT last_value, is_called FROM ${sequenceName}`
  );
  return {
    name: sequenceName,
    lastValue: String(state[0].last_value),
    isCalled: state[0].is_called,
  };
}

async function main() {
  const connectionString = process.env.DIRECT_URL || process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DIRECT_URL atau DATABASE_URL wajib tersedia untuk backup.');
  }

  const source = new URL(connectionString);
  const generatedAt = new Date();
  const stamp = generatedAt.toISOString().replace(/[:.]/g, '-');
  const baseName = `sikawmo-phase2a-${stamp}`;
  const sqlPath = path.join(backupDir, `${baseName}.sql`);
  const manifestPath = path.join(backupDir, `${baseName}.json`);
  const checksumPath = path.join(backupDir, `${baseName}.sql.sha256`);

  await mkdir(backupDir, { recursive: true });

  const manifest = {
    format: 'sikawmo-logical-backup-v1',
    generatedAt: generatedAt.toISOString(),
    source: {
      host: source.hostname,
      port: source.port || '5432',
      database: source.pathname.replace(/^\//, ''),
    },
    tables: {},
    sequences: {},
    migrations: [],
  };

  const statements = [
    `-- SIKAWMO logical backup generated at ${generatedAt.toISOString()}`,
    `-- Source: ${source.hostname}:${source.port || '5432'}${source.pathname}`,
    `-- Restore only into a clean database with the matching Prisma migrations.`,
    `SET TIME ZONE 'UTC';`,
    `SET standard_conforming_strings = on;`,
    `BEGIN;`,
    `SET session_replication_role = replica;`,
  ];

  for (const table of tables) {
    const columns = await getColumns(table);
    if (!columns.length) throw new Error(`Tabel ${table} tidak ditemukan.`);

    const rows = await prisma.$queryRawUnsafe(
      `SELECT * FROM "public"."${table}" ORDER BY "id" ASC`
    );
    manifest.tables[table] = {
      columns,
      rowCount: rows.length,
    };

    for (const row of rows) {
      const values = columns.map((column) => sqlLiteral(row[column])).join(', ');
      statements.push(
        `INSERT INTO "public"."${table}" (${columns.map((column) => `"${column}"`).join(', ')}) VALUES (${values});`
      );
    }

    const sequence = await getSequenceState(table);
    if (sequence) {
      manifest.sequences[table] = sequence;
      statements.push(
        `SELECT setval(${quoteLiteral(sequence.name)}, ${sequence.lastValue}, ${sequence.isCalled ? 'true' : 'false'});`
      );
    }
  }

  statements.push('COMMIT;');

  const migrationRoot = path.join(root, 'prisma', 'migrations');
  const migrationDirs = (await readdir(migrationRoot, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

  for (const migration of migrationDirs) {
    const sql = await readFile(path.join(migrationRoot, migration, 'migration.sql'), 'utf8');
    manifest.migrations.push({ name: migration, sha256: sha256(sql) });
  }

  const sql = `${statements.join('\n')}\n`;
  const sqlHash = sha256(sql);
  manifest.sqlSha256 = sqlHash;

  await writeFile(sqlPath, sql, 'utf8');
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  await writeFile(checksumPath, `${sqlHash}  ${path.basename(sqlPath)}\n`, 'utf8');

  console.log(JSON.stringify({
    backup: sqlPath,
    manifest: manifestPath,
    checksum: checksumPath,
    sha256: sqlHash,
    rowCounts: Object.fromEntries(
      Object.entries(manifest.tables).map(([table, value]) => [table, value.rowCount])
    ),
  }, null, 2));
}

main()
  .catch((error) => {
    console.error('Backup gagal:', error.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
