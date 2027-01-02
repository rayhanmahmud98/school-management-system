import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hasDatabaseConfig } from '../config/env.ts';
import { closePool, getPool } from './pool.ts';
import {
  type AppliedMigrationRecord,
  diagnoseDatabaseError,
  loadDiscoveredMigrationsFromDisk,
  reconcileMigrations,
} from './verification.ts';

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

async function loadMigrationFiles(): Promise<MigrationFile[]> {
  const entries = await fs.readdir(migrationsDir, { withFileTypes: true });
  const sqlFiles = entries
    .filter((entry) => entry.isFile() && /^\d+_.+\.sql$/.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

  const seenVersions = new Set<string>();
  const migrations: MigrationFile[] = [];
  for (const filename of sqlFiles) {
    const version = filename.split('_')[0] ?? filename;
    if (seenVersions.has(version)) {
      throw new Error(`Duplicate migration version prefix "${version}" detected (${filename}).`);
    }
    seenVersions.add(version);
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

async function getAppliedMigrations(
  queryable: { query: typeof import('pg').Pool.prototype.query } = getPool(),
): Promise<Map<string, AppliedMigrationRow>> {
  const result = await queryable.query<AppliedMigrationRow>(
    'SELECT version, checksum, applied_at::text FROM schema_migrations ORDER BY version ASC',
  );
  return new Map(result.rows.map((row) => [row.version, row]));
}

export async function runMigrations(): Promise<string[]> {
  const pool = getPool();
  const client = await pool.connect();
  const executed: string[] = [];

  try {
    // Serialize concurrent migration runs across replicas on the same dedicated session.
    await client.query(`SELECT pg_advisory_lock(hashtext('school_monitor_schema_migrations'))`);

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        filename TEXT NOT NULL,
        checksum TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    const files = await loadMigrationFiles();
    const applied = await getAppliedMigrations(client);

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

      await client.query('BEGIN');
      try {
        await client.query(migration.sql);
        await client.query(
          'INSERT INTO schema_migrations (version, filename, checksum) VALUES ($1, $2, $3)',
          [migration.version, migration.filename, migration.checksum],
        );
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }

      executed.push(migration.filename);
      console.log(`Applied migration: ${migration.filename}`);
    }

    return executed;
  } finally {
    await client
      .query(`SELECT pg_advisory_unlock(hashtext('school_monitor_schema_migrations'))`)
      .catch(() => undefined);
    client.release();
  }
}

export async function printMigrationStatus(): Promise<void> {
  const discovery = await loadDiscoveredMigrationsFromDisk(migrationsDir);
  console.log(`Discovered migration files: ${discovery.files.length}`);
  if (discovery.duplicateVersions.length > 0) {
    console.error('[error] Duplicate migration version prefixes:', discovery.duplicateVersions);
  }
  if (discovery.missingVersions.length > 0) {
    console.error('[error] Missing expected migration versions (001–020):', discovery.missingVersions);
  }
  if (discovery.crlfFiles.length > 0) {
    console.warn('[warn] CRLF line endings detected:', discovery.crlfFiles.join(', '));
  }

  const pool = getPool();
  await pool.query('SELECT 1');
  console.log('Database connectivity: connected');

  const historyCheck = await pool.query<{ reg: string | null }>(
    `SELECT to_regclass('public.schema_migrations')::text AS reg`,
  );

  let appliedRows: AppliedMigrationRecord[] = [];
  if (historyCheck.rows[0]?.reg) {
    const result = await pool.query<AppliedMigrationRecord>(
      'SELECT version, filename, checksum, applied_at::text FROM schema_migrations ORDER BY version ASC',
    );
    appliedRows = result.rows;
  } else {
    console.log('Migration history table: not initialized yet (all discovered migrations are pending)');
  }

  const reconciliation = reconcileMigrations(discovery, appliedRows);
  const appliedByVersion = new Map(appliedRows.map((r) => [r.version, r]));
  const mismatchSet = new Set(reconciliation.checksumMismatches.map((m) => m.version));

  if (discovery.files.length === 0) {
    console.log('No migration files found.');
    return;
  }

  for (const migration of discovery.files) {
    const record = appliedByVersion.get(migration.version);
    if (record) {
      const drift = mismatchSet.has(migration.version) ? ' (CHECKSUM MISMATCH)' : '';
      const renamed =
        record.filename && record.filename !== migration.filename
          ? ` (RECORDED AS ${record.filename})`
          : '';
      console.log(`[applied] ${migration.filename} — ${record.applied_at}${drift}${renamed}`);
    } else {
      console.log(`[pending] ${migration.filename}`);
    }
  }

  for (const missing of reconciliation.missingFiles) {
    console.error(
      `[missing-file] ${missing.version} (${missing.filename ?? 'unknown'}) is recorded in DB but missing on disk`,
    );
  }
  for (const extra of reconciliation.unexpectedHistory) {
    console.error(
      `[unexpected-history] ${extra.version} (${extra.filename ?? 'unknown'}) recorded at ${extra.applied_at}`,
    );
  }

  console.log(
    `\nSummary: discovered=${reconciliation.discoveredCount}, applied=${reconciliation.applied.length}, pending=${reconciliation.pending.length}, failed=0 (per-migration transactions roll back on failure), checksumMismatches=${reconciliation.checksumMismatches.length}, missingFiles=${reconciliation.missingFiles.length}, unexpectedHistory=${reconciliation.unexpectedHistory.length}`,
  );
}

async function main(): Promise<void> {
  const command = process.argv[2] ?? 'up';

  if (!hasDatabaseConfig()) {
    const diag = diagnoseDatabaseError({ code: 'DATABASE_NOT_CONFIGURED' });
    console.error(`${diag.summary} (${diag.code})`);
    console.error(`Windows hint: ${diag.windowsHint}`);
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
    const diag = diagnoseDatabaseError(error);
    console.error(`Migration command failed: ${diag.summary} (${diag.code})`);
    console.error(`Windows hint: ${diag.windowsHint}`);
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
