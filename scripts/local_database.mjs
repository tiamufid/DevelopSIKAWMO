import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = path.join(root, '.local', 'sikawmo-dev');
const databaseUrl = 'postgresql://postgres:postgres@127.0.0.1:55432/postgres?connection_limit=1&pgbouncer=true';
const localAuthSecret = 'sikawmo-local-development-only-secret-2026';
const localCronSecret = 'sikawmo-local-development-only-cron-secret-2026';
const env = {
  ...process.env,
  DATABASE_URL: databaseUrl,
  DIRECT_URL: databaseUrl,
  AUTH_SECRET: process.env.AUTH_SECRET?.length >= 32
    ? process.env.AUTH_SECRET
    : localAuthSecret,
  CRON_SECRET: process.env.CRON_SECRET?.length >= 32
    ? process.env.CRON_SECRET
    : localCronSecret,
};

let db;
let server;
let child;
let stopping = false;

async function startDatabase() {
  await mkdir(dataDir, { recursive: true });
  db = await PGlite.create(dataDir);
  server = new PGLiteSocketServer({
    db,
    host: '127.0.0.1',
    port: 55432,
    maxConnections: 10,
  });
  await server.start();
  console.log(`Local PGlite database ready at ${databaseUrl}`);
}

function runNode(args, childEnv = env) {
  return new Promise((resolve, reject) => {
    const processHandle = spawn(process.execPath, args, {
      cwd: root,
      env: childEnv,
      stdio: 'inherit',
    });

    processHandle.once('error', reject);
    processHandle.once('close', (code) => resolve(code ?? 1));
  });
}

function launchNext() {
  child = spawn(
    process.execPath,
    [path.join(root, 'node_modules', 'next', 'dist', 'bin', 'next'), 'dev', '--turbopack'],
    {
      cwd: root,
      env: { ...env, NODE_ENV: 'development' },
      stdio: 'inherit',
    }
  );

  child.once('error', async (error) => {
    console.error('Failed to start Next.js:', error);
    await shutdown(1);
  });
  child.once('close', async (code) => {
    child = null;
    await shutdown(code ?? 0);
  });
}

async function shutdown(exitCode = 0) {
  if (stopping) return;
  stopping = true;

  if (child && !child.killed) child.kill('SIGTERM');
  if (server) await server.stop();
  if (db) await db.close();

  process.exitCode = exitCode;
}

const command = process.argv[2];
const args = process.argv.slice(3);

if (command === 'server') {
  await startDatabase();
  process.once('SIGINT', () => shutdown(0));
  process.once('SIGTERM', () => shutdown(0));
} else if (command === 'dev') {
  await startDatabase();
  const migrationExitCode = await runNode([
    path.join(root, 'node_modules', 'prisma', 'build', 'index.js'),
    'migrate',
    'deploy',
  ]);
  if (migrationExitCode !== 0) {
    await shutdown(migrationExitCode);
  } else {
    launchNext();
    process.once('SIGINT', () => shutdown(0));
    process.once('SIGTERM', () => shutdown(0));
  }
} else if (command === 'run') {
  if (args.length === 0) {
    console.error('Perintah Node wajib disertakan setelah "run".');
    process.exitCode = 1;
  } else {
    await startDatabase();
    try {
      process.exitCode = await runNode(args);
    } finally {
      await shutdown(process.exitCode || 0);
    }
  }
} else {
  console.error('Gunakan: server, dev, atau run <node-script> [args...]');
  process.exitCode = 1;
}
