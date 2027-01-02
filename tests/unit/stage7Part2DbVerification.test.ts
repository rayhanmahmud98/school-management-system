import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  type SchemaCatalogSnapshot,
  EXPECTED_CHECK_CONSTRAINTS,
  EXPECTED_FOREIGN_KEY_TABLES,
  EXPECTED_FUNCTIONS,
  EXPECTED_KEY_COLUMNS,
  EXPECTED_MIGRATION_VERSIONS,
  EXPECTED_TABLES,
  EXPECTED_TRIGGERS,
  EXPECTED_UNIQUE_INDEXES,
  analyzeMigrationFiles,
  diagnoseDatabaseError,
  evaluateSchemaIntegrity,
  loadDiscoveredMigrationsFromDisk,
  reconcileMigrations,
  redactSensitiveConnectionText,
} from '../../server/db/verification.ts';
import { hasDatabaseConfig } from '../../server/config/env.ts';

const ROOT = process.cwd();
const MIGRATIONS_DIR = path.join(ROOT, 'server', 'db', 'migrations');

function makeHealthySnapshot(): SchemaCatalogSnapshot {
  const columns = new Map<string, Set<string>>();
  for (const [table, cols] of Object.entries(EXPECTED_KEY_COLUMNS)) {
    columns.set(table, new Set(cols));
  }
  const checkConstraints = new Map<string, Set<string>>();
  for (const { table, constraint } of EXPECTED_CHECK_CONSTRAINTS) {
    const set = checkConstraints.get(table) ?? new Set<string>();
    set.add(constraint);
    checkConstraints.set(table, set);
  }
  return {
    tables: new Set(EXPECTED_TABLES),
    columns,
    primaryKeyTables: new Set(EXPECTED_TABLES),
    foreignKeyTables: new Set(EXPECTED_FOREIGN_KEY_TABLES),
    checkConstraints,
    uniqueIndexes: new Set(EXPECTED_UNIQUE_INDEXES),
    triggers: new Set(EXPECTED_TRIGGERS),
    functions: new Set(EXPECTED_FUNCTIONS),
  };
}

// Note: All tests below are unit, filesystem, and mocked-catalog contract tests.
// Live PostgreSQL integration tests require an active PostgreSQL server and are NOT verified here.

test('1 & 2. database configuration reports missing credentials when unset', () => {
  // In this AI Studio container no DATABASE_URL / PG* variables are set.
  if (!process.env.DATABASE_URL && !process.env.PGHOST) {
    assert.equal(hasDatabaseConfig(), false);
  }
  const diag = diagnoseDatabaseError({ code: 'DATABASE_NOT_CONFIGURED' });
  assert.equal(diag.category, 'config_missing');
  assert.equal(diag.code, 'DATABASE_NOT_CONFIGURED');
  assert.match(diag.windowsHint, /Copy-Item \.env\.example \.env/);
});

test('3 & 16. diagnostics classify connection failures and redact passwords/URLs', () => {
  const connRefused = diagnoseDatabaseError({
    code: 'ECONNREFUSED',
    message: 'connect ECONNREFUSED 127.0.0.1:5432',
  });
  assert.equal(connRefused.category, 'connection_refused');
  assert.match(connRefused.windowsHint, /Get-Service postgresql\*/);

  const authFail = diagnoseDatabaseError({
    code: '28P01',
    message: 'password authentication failed for postgresql://app:superSecretPass@127.0.0.1:5432/sms',
  });
  assert.equal(authFail.category, 'auth_failed');
  assert.doesNotMatch(authFail.summary, /superSecretPass/);
  assert.doesNotMatch(authFail.windowsHint, /superSecretPass/);

  const dbMissing = diagnoseDatabaseError({
    code: '3D000',
    message: 'database "school_monitor" does not exist',
  });
  assert.equal(dbMissing.category, 'database_not_found');

  const permDenied = diagnoseDatabaseError({
    code: '42501',
    message: 'permission denied for table journal_entries',
  });
  assert.equal(permDenied.category, 'permission_denied');

  const sslErr = diagnoseDatabaseError(new Error('self-signed certificate in certificate chain'));
  assert.equal(sslErr.category, 'ssl_error');

  const redacted = redactSensitiveConnectionText(
    'Failed connecting to postgresql://user:mySecret123@host:5432/db with password=abc PGPASSWORD=xyz',
  );
  assert.doesNotMatch(redacted, /mySecret123|abc|xyz/);
  assert.match(redacted, /\[REDACTED\]/);
});

test('4 & 5. real migrations 001–020 are discovered in order with LF endings and no gaps/duplicates', async () => {
  const discovery = await loadDiscoveredMigrationsFromDisk(MIGRATIONS_DIR);
  assert.equal(discovery.files.length, 20);
  assert.deepEqual(
    discovery.files.map((f) => f.version),
    EXPECTED_MIGRATION_VERSIONS,
  );
  assert.equal(discovery.duplicateVersions.length, 0);
  assert.equal(discovery.missingVersions.length, 0);
  assert.equal(discovery.crlfFiles.length, 0);
  assert.equal(discovery.outOfOrder, false);
});

test('6 & 8. detects duplicate migration prefixes, missing sequence numbers, and out-of-order input', () => {
  const analysis = analyzeMigrationFiles(
    [
      { filename: '002_second.sql', sql: 'SELECT 2;\n' },
      { filename: '001_first.sql', sql: 'SELECT 1;\n' },
      { filename: '002_dup.sql', sql: 'SELECT 22;\n' },
      { filename: '004_crlf.sql', sql: 'SELECT 4;\r\n' },
    ],
    ['001', '002', '003', '004'],
  );

  assert.equal(analysis.outOfOrder, true);
  assert.equal(analysis.duplicateVersions.length, 1);
  assert.equal(analysis.duplicateVersions[0]!.version, '002');
  assert.deepEqual(analysis.missingVersions, ['003']);
  assert.deepEqual(analysis.crlfFiles, ['004_crlf.sql']);
});

test('7 & 9. reconciliation reports pending migrations, checksum mismatches, missing files, and unexpected history', () => {
  const discovery = analyzeMigrationFiles(
    [
      { filename: '001_a.sql', sql: 'CREATE TABLE a (id INT);\n' },
      { filename: '002_b.sql', sql: 'CREATE TABLE b (id INT);\n' },
      { filename: '003_c.sql', sql: 'CREATE TABLE c (id INT);\n' },
    ],
    ['001', '002', '003'],
  );

  const rec = reconcileMigrations(discovery, [
    {
      version: '001',
      filename: '001_a.sql',
      checksum: discovery.files[0]!.checksum,
      applied_at: '2026-12-30T00:00:00Z',
    },
    {
      version: '002',
      filename: '002_b_renamed.sql',
      checksum: 'badchecksum',
      applied_at: '2026-12-30T00:01:00Z',
    },
    {
      version: '099',
      filename: '099_ghost.sql',
      checksum: 'ghostchecksum',
      applied_at: '2026-12-30T00:02:00Z',
    },
  ]);

  assert.equal(rec.isHealthy, false);
  assert.equal(rec.applied.length, 2);
  assert.deepEqual(
    rec.pending.map((m) => m.filename),
    ['003_c.sql'],
  );
  assert.equal(rec.checksumMismatches.length, 1);
  assert.equal(rec.checksumMismatches[0]!.version, '002');
  assert.equal(rec.filenameMismatches.length, 1);
  assert.equal(rec.missingFiles.length, 1);
  assert.equal(rec.missingFiles[0]!.version, '099');
  assert.equal(rec.unexpectedHistory.length, 1);
});

test('10. healthy catalog snapshot passes full schema integrity verification', () => {
  const result = evaluateSchemaIntegrity(makeHealthySnapshot());
  assert.equal(result.isHealthy, true);
  assert.equal(result.missingTables.length, 0);
  assert.equal(result.missingColumns.length, 0);
  assert.equal(result.missingPrimaryKeys.length, 0);
  assert.equal(result.missingForeignKeys.length, 0);
  assert.equal(result.missingCheckConstraints.length, 0);
  assert.equal(result.missingUniqueIndexes.length, 0);
  assert.equal(result.missingTriggers.length, 0);
  assert.equal(result.missingFunctions.length, 0);
  assert.equal(result.checkedCounts.tables, 103);
});

test('11–15. detects missing table, column, constraint, unique index, trigger, and function', () => {
  const snap = makeHealthySnapshot();
  snap.tables.delete('legacy_cutover_executions');
  snap.columns.get('journal_entry_lines')?.delete('debit_amount');
  snap.primaryKeyTables.delete('users');
  snap.foreignKeyTables.delete('payment_allocations');
  snap.checkConstraints.get('legacy_cutover_batches')?.delete('legacy_cutover_batches_no_self_approval');
  snap.uniqueIndexes.delete('idx_cutover_exec_entries_posted_source_unique');
  snap.triggers.delete('trg_journal_entries_immutable');
  snap.functions.delete('validate_journal_entry_balance');

  const res = evaluateSchemaIntegrity(snap);
  assert.equal(res.isHealthy, false);
  assert.deepEqual(res.missingTables, ['legacy_cutover_executions']);
  assert.deepEqual(res.missingColumns, [{ table: 'journal_entry_lines', column: 'debit_amount' }]);
  assert.deepEqual(res.missingPrimaryKeys, ['users']);
  assert.deepEqual(res.missingForeignKeys, ['payment_allocations']);
  assert.deepEqual(res.missingCheckConstraints, [
    { table: 'legacy_cutover_batches', constraint: 'legacy_cutover_batches_no_self_approval' },
  ]);
  assert.deepEqual(res.missingUniqueIndexes, ['idx_cutover_exec_entries_posted_source_unique']);
  assert.deepEqual(res.missingTriggers, ['trg_journal_entries_immutable']);
  assert.deepEqual(res.missingFunctions, ['validate_journal_entry_balance']);
});

test('manifest contract: every expected table, unique index, trigger, and function exists in migrations 001–020', async () => {
  const discovery = await loadDiscoveredMigrationsFromDisk(MIGRATIONS_DIR);
  const combinedSql = discovery.files.map((f) => f.sql).join('\n');

  for (const table of EXPECTED_TABLES) {
    const re = new RegExp(`CREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${table}\\b`, 'i');
    assert.match(combinedSql, re, `Table "${table}" missing from migrations 001–020`);
  }
  for (const idx of EXPECTED_UNIQUE_INDEXES) {
    const re = new RegExp(`CREATE\\s+UNIQUE\\s+INDEX\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${idx}\\b`, 'i');
    assert.match(combinedSql, re, `Unique index "${idx}" missing from migrations 001–020`);
  }
  for (const trg of EXPECTED_TRIGGERS) {
    const re = new RegExp(`CREATE\\s+TRIGGER\\s+${trg}\\b`, 'i');
    assert.match(combinedSql, re, `Trigger "${trg}" missing from migrations 001–020`);
  }
  for (const fn of EXPECTED_FUNCTIONS) {
    const re = new RegExp(`CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+${fn}\\b`, 'i');
    assert.match(combinedSql, re, `Function "${fn}" missing from migrations 001–020`);
  }
  for (const { constraint } of EXPECTED_CHECK_CONSTRAINTS) {
    const re = new RegExp(`CONSTRAINT\\s+${constraint}\\b`, 'i');
    assert.match(combinedSql, re, `Constraint "${constraint}" missing from migrations 001–020`);
  }
});

test('package.json exposes db:status, db:verify, and db:migrate and verify.ts is strictly read-only', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
    scripts: Record<string, string>;
  };
  assert.equal(pkg.scripts['db:status'], 'tsx server/db/migrate.ts status');
  assert.equal(pkg.scripts['db:verify'], 'tsx server/db/verify.ts');
  assert.equal(pkg.scripts['db:migrate'], 'tsx server/db/migrate.ts up');

  const verifySrc = fs.readFileSync(path.join(ROOT, 'server/db/verify.ts'), 'utf8');
  assert.doesNotMatch(verifySrc, /\b(CREATE|ALTER|DROP|INSERT|UPDATE|DELETE|TRUNCATE)\s+(TABLE|INTO|FROM|INDEX)/i);
  assert.match(verifySrc, /closePool\(\)/);
});
