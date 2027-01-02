import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hasDatabaseConfig } from '../config/env.ts';
import { closePool, getPool } from './pool.ts';
import {
  type AppliedMigrationRecord,
  type SchemaCatalogSnapshot,
  diagnoseDatabaseError,
  evaluateSchemaIntegrity,
  loadDiscoveredMigrationsFromDisk,
  reconcileMigrations,
} from './verification.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const migrationsDir = path.join(__dirname, 'migrations');

async function verifyDatabase(): Promise<number> {
  console.log('=== SCHOOL MONITOR — Read-Only Database Verification ===\n');

  // 1. Validate local migration files first (read-only filesystem check)
  const discovery = await loadDiscoveredMigrationsFromDisk(migrationsDir);
  console.log(`[files] Discovered ${discovery.files.length} migration file(s) in server/db/migrations`);
  if (discovery.duplicateVersions.length > 0) {
    console.error('[FAIL] Duplicate migration prefixes:', discovery.duplicateVersions);
  }
  if (discovery.missingVersions.length > 0) {
    console.error('[FAIL] Missing expected migration versions (001–020):', discovery.missingVersions);
  }
  if (discovery.crlfFiles.length > 0) {
    console.warn('[WARN] CRLF line endings detected in SQL file(s):', discovery.crlfFiles.join(', '));
  }

  // 2. Check database configuration (never print credentials or connection strings)
  if (!hasDatabaseConfig()) {
    const diag = diagnoseDatabaseError({ code: 'DATABASE_NOT_CONFIGURED' });
    console.error(`\n[FAIL] ${diag.summary} (${diag.code})`);
    console.error(`       Windows hint: ${diag.windowsHint}`);
    return 1;
  }

  let hasFailure =
    discovery.duplicateVersions.length > 0 || discovery.missingVersions.length > 0;

  try {
    const pool = getPool();

    // 3. Database identity & connectivity
    const identityRes = await pool.query<{
      db_name: string;
      db_user: string;
      server_addr: string | null;
      server_port: number | null;
      pg_version: string;
    }>(
      `SELECT
         current_database() AS db_name,
         current_user AS db_user,
         inet_server_addr()::text AS server_addr,
         inet_server_port() AS server_port,
         version() AS pg_version`,
    );
    const id = identityRes.rows[0];
    console.log('\n[connection] OK');
    console.log(`  database : ${id?.db_name ?? 'unknown'}`);
    console.log(`  user     : ${id?.db_user ?? 'unknown'}`);
    console.log(`  endpoint : ${id?.server_addr ?? 'local'}:${id?.server_port ?? 'unknown'}`);
    console.log(`  version  : ${id?.pg_version ?? 'unknown'}`);

    // 4. Migration history table check (strictly read-only)
    const tableCheck = await pool.query<{ reg: string | null }>(
      `SELECT to_regclass('public.schema_migrations')::text AS reg`,
    );
    if (!tableCheck.rows[0]?.reg) {
      console.error('\n[FAIL] public.schema_migrations table does not exist.');
      console.error('       Run "npm run db:migrate" to initialize schema_migrations and apply pending migrations.');
      return 1;
    }

    const appliedRes = await pool.query<AppliedMigrationRecord>(
      `SELECT version, filename, checksum, applied_at::text
       FROM schema_migrations
       ORDER BY version ASC`,
    );
    const reconciliation = reconcileMigrations(discovery, appliedRes.rows);

    console.log('\n[migrations]');
    console.log(`  discovered          : ${reconciliation.discoveredCount}`);
    console.log(`  applied             : ${reconciliation.applied.length}`);
    console.log(`  pending             : ${reconciliation.pending.length}`);
    console.log(`  checksum mismatches : ${reconciliation.checksumMismatches.length}`);
    console.log(`  filename mismatches : ${reconciliation.filenameMismatches.length}`);
    console.log(`  missing files       : ${reconciliation.missingFiles.length}`);
    console.log(`  unexpected history  : ${reconciliation.unexpectedHistory.length}`);

    if (reconciliation.pending.length > 0) {
      hasFailure = true;
      console.error('  [FAIL] Pending migrations:', reconciliation.pending.map((m) => m.filename).join(', '));
    }
    if (reconciliation.checksumMismatches.length > 0) {
      hasFailure = true;
      for (const m of reconciliation.checksumMismatches) {
        console.error(
          `  [FAIL] Checksum mismatch for ${m.filename} (recorded=${m.recordedChecksum.slice(0, 12)}, expected=${m.expectedChecksum.slice(0, 12)})`,
        );
      }
    }
    if (reconciliation.filenameMismatches.length > 0) {
      hasFailure = true;
      for (const m of reconciliation.filenameMismatches) {
        console.error(
          `  [FAIL] Filename mismatch for version ${m.version} (recorded=${m.recordedFilename}, disk=${m.fileFilename})`,
        );
      }
    }
    if (reconciliation.missingFiles.length > 0) {
      hasFailure = true;
      console.error(
        '  [FAIL] Recorded in DB but missing on disk:',
        reconciliation.missingFiles.map((r) => `${r.version}:${r.filename ?? ''}`).join(', '),
      );
    }
    if (reconciliation.unexpectedHistory.length > 0) {
      hasFailure = true;
      console.error(
        '  [FAIL] Unexpected migration history rows:',
        reconciliation.unexpectedHistory.map((r) => `${r.version}:${r.filename ?? ''}`).join(', '),
      );
    }

    // 5. Read-only schema catalog snapshot (tables, columns, PKs, FKs, CHECKs, unique indexes, triggers, functions)
    const [tablesRes, colsRes, pkRes, fkRes, chkRes, idxRes, trgRes, fnRes] = await Promise.all([
      pool.query<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
      ),
      pool.query<{ table_name: string; column_name: string }>(
        `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'`,
      ),
      pool.query<{ table_name: string }>(
        `SELECT DISTINCT table_name FROM information_schema.table_constraints WHERE table_schema = 'public' AND constraint_type = 'PRIMARY KEY'`,
      ),
      pool.query<{ table_name: string }>(
        `SELECT DISTINCT table_name FROM information_schema.table_constraints WHERE table_schema = 'public' AND constraint_type = 'FOREIGN KEY'`,
      ),
      pool.query<{ table_name: string; constraint_name: string }>(
        `SELECT table_name, constraint_name FROM information_schema.table_constraints WHERE table_schema = 'public' AND constraint_type = 'CHECK'`,
      ),
      pool.query<{ indexname: string }>(
        `SELECT ci.relname AS indexname
         FROM pg_index ix
         INNER JOIN pg_class ci ON ci.oid = ix.indexrelid
         INNER JOIN pg_namespace n ON n.oid = ci.relnamespace
         WHERE n.nspname = 'public' AND ix.indisunique = true`,
      ),
      pool.query<{ trigger_name: string }>(
        `SELECT DISTINCT t.tgname AS trigger_name
         FROM pg_trigger t
         INNER JOIN pg_class c ON c.oid = t.tgrelid
         INNER JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND NOT t.tgisinternal`,
      ),
      pool.query<{ proname: string }>(
        `SELECT DISTINCT p.proname
         FROM pg_proc p
         INNER JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'public'`,
      ),
    ]);

    const columns = new Map<string, Set<string>>();
    for (const row of colsRes.rows) {
      const set = columns.get(row.table_name) ?? new Set<string>();
      set.add(row.column_name);
      columns.set(row.table_name, set);
    }

    const checkConstraints = new Map<string, Set<string>>();
    for (const row of chkRes.rows) {
      const set = checkConstraints.get(row.table_name) ?? new Set<string>();
      set.add(row.constraint_name);
      checkConstraints.set(row.table_name, set);
    }

    const snapshot: SchemaCatalogSnapshot = {
      tables: new Set(tablesRes.rows.map((r) => r.table_name)),
      columns,
      primaryKeyTables: new Set(pkRes.rows.map((r) => r.table_name)),
      foreignKeyTables: new Set(fkRes.rows.map((r) => r.table_name)),
      checkConstraints,
      uniqueIndexes: new Set(idxRes.rows.map((r) => r.indexname)),
      triggers: new Set(trgRes.rows.map((r) => r.trigger_name)),
      functions: new Set(fnRes.rows.map((r) => r.proname)),
    };

    const schema = evaluateSchemaIntegrity(snapshot);
    console.log('\n[schema]');
    console.log(`  tables checked            : ${schema.checkedCounts.tables} (missing: ${schema.missingTables.length})`);
    console.log(`  key columns checked       : ${schema.checkedCounts.columns} (missing: ${schema.missingColumns.length})`);
    console.log(`  primary keys checked      : ${schema.checkedCounts.primaryKeys} (missing: ${schema.missingPrimaryKeys.length})`);
    console.log(`  foreign keys checked      : ${schema.checkedCounts.foreignKeys} (missing: ${schema.missingForeignKeys.length})`);
    console.log(`  check constraints checked : ${schema.checkedCounts.checkConstraints} (missing: ${schema.missingCheckConstraints.length})`);
    console.log(`  unique indexes checked    : ${schema.checkedCounts.uniqueIndexes} (missing: ${schema.missingUniqueIndexes.length})`);
    console.log(`  triggers checked          : ${schema.checkedCounts.triggers} (missing: ${schema.missingTriggers.length})`);
    console.log(`  functions checked         : ${schema.checkedCounts.functions} (missing: ${schema.missingFunctions.length})`);

    if (!schema.isHealthy) {
      hasFailure = true;
      if (schema.missingTables.length) console.error('  [FAIL] Missing tables:', schema.missingTables.join(', '));
      if (schema.missingColumns.length) {
        console.error(
          '  [FAIL] Missing columns:',
          schema.missingColumns.map((c) => `${c.table}.${c.column}`).join(', '),
        );
      }
      if (schema.missingPrimaryKeys.length) console.error('  [FAIL] Tables missing PK:', schema.missingPrimaryKeys.join(', '));
      if (schema.missingForeignKeys.length) console.error('  [FAIL] Tables missing FK:', schema.missingForeignKeys.join(', '));
      if (schema.missingCheckConstraints.length) {
        console.error(
          '  [FAIL] Missing CHECK constraints:',
          schema.missingCheckConstraints.map((c) => `${c.table}.${c.constraint}`).join(', '),
        );
      }
      if (schema.missingUniqueIndexes.length) console.error('  [FAIL] Missing unique indexes:', schema.missingUniqueIndexes.join(', '));
      if (schema.missingTriggers.length) console.error('  [FAIL] Missing triggers:', schema.missingTriggers.join(', '));
      if (schema.missingFunctions.length) console.error('  [FAIL] Missing functions:', schema.missingFunctions.join(', '));
    }

    if (hasFailure) {
      console.error('\nRESULT: FAILED — Database verification found one or more issues.');
      return 1;
    }

    console.log('\nRESULT: PASS — All 20 migrations and required schema objects verified (read-only).');
    return 0;
  } catch (error) {
    const diag = diagnoseDatabaseError(error);
    console.error(`\n[FAIL] ${diag.summary} (${diag.code})`);
    console.error(`       Windows hint: ${diag.windowsHint}`);
    return 1;
  } finally {
    await closePool();
  }
}

void verifyDatabase().then((code) => {
  process.exitCode = code;
});
