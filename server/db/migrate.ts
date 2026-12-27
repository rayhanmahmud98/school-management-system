import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hasDatabaseConfig } from '../config/env.ts';
import { closePool, getPool, withTransaction } from './pool.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const migrationsDir = path.join(__dirname, 'migrations');

interface MigrationFile {
  version: string;
  filename: string;
  sql: string;
  checksum: string;
}

interface AppliedMigrationRow {
  version: string;
  checksum: string;
  applied_at: string;
}

async function ensureMigrationsTable(): Promise<void> {
  const pool = getPool();
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      filename TEXT NOT NULL,
      checksum TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
}

async function loadMigrationFiles(): Promise<MigrationFile[]> {
  const entries = await fs.readdir(migrationsDir, { withFileTypes: true });
  const sqlFiles = entries
    .filter((entry) => entry.isFile() && /^\d+_.+\.sql$/.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

  const migrations: MigrationFile[] = [];
  for (const filename of sqlFiles) {
    const version = filename.split('_')[0] ?? filename;
    const fullPath = path.resolve(migrationsDir, filename);
    if (!fullPath.startsWith(migrationsDir + path.sep)) {
      throw new Error(`Invalid migration path: ${filename}`);
    }
    const sql = await fs.readFile(fullPath, 'utf-8');
    const checksum = crypto.createHash('sha256').update(sql).digest('hex');
    migrations.push({ version, filename, sql, checksum });
  }
  return migrations;
}

async function getAppliedMigrations(): Promise<Map<string, AppliedMigrationRow>> {
  const pool = getPool();
  const result = await pool.query<AppliedMigrationRow>(
    'SELECT version, checksum, applied_at::text FROM schema_migrations ORDER BY version ASC',
  );
  return new Map(result.rows.map((row) => [row.version, row]));
}

export async function runMigrations(): Promise<string[]> {
  await ensureMigrationsTable();
  const files = await loadMigrationFiles();
  const applied = await getAppliedMigrations();
  const executed: string[] = [];

  for (const migration of files) {
    const existing = applied.get(migration.version);
    if (existing) {
      if (existing.checksum !== migration.checksum) {
        throw new Error(
          `Migration checksum mismatch for ${migration.filename}. Applied migrations are immutable.`,
        );
      }
      continue;
    }

    await withTransaction(async (client) => {
      await client.query(migration.sql);
      await client.query(
        'INSERT INTO schema_migrations (version, filename, checksum) VALUES ($1, $2, $3)',
        [migration.version, migration.filename, migration.checksum],
      );
    });

    executed.push(migration.filename);
    console.log(`Applied migration: ${migration.filename}`);
  }

  return executed;
}

export async function printMigrationStatus(): Promise<void> {
  await ensureMigrationsTable();
  const files = await loadMigrationFiles();
  const applied = await getAppliedMigrations();

  if (files.length === 0) {
    console.log('No migration files found.');
    return;
  }

  for (const migration of files) {
    const record = applied.get(migration.version);
    if (record) {
      const drift = record.checksum !== migration.checksum ? ' (CHECKSUM MISMATCH)' : '';
      console.log(`[applied] ${migration.filename} — ${record.applied_at}${drift}`);
    } else {
      console.log(`[pending] ${migration.filename}`);
    }
  }
}

async function main(): Promise<void> {
  const command = process.argv[2] ?? 'up';

  if (!hasDatabaseConfig()) {
    console.error(
      'PostgreSQL is not configured. Set DATABASE_URL or PGHOST, PGDATABASE, PGUSER, and PGPASSWORD before running migrations.',
    );
    process.exitCode = 1;
    return;
  }

  try {
    if (command === 'up') {
      const executed = await runMigrations();
      if (executed.length === 0) {
        console.log('Database schema is already up to date.');
      }
    } else if (command === 'status') {
      await printMigrationStatus();
    } else {
      console.error(`Unknown migration command "${command}". Use "up" or "status".`);
      process.exitCode = 1;
    }
  } catch (error) {
    console.error('Migration failed:', error instanceof Error ? error.message : error);
    process.exitCode = 1;
  } finally {
    await closePool();
  }
}

const isDirectExecution =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectExecution) {
  void main();
}
