import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const MIGRATIONS_DIR = path.resolve(process.cwd(), 'server/db/migrations');
const MIGRATION_017 = path.join(MIGRATIONS_DIR, '017_reconciliation_foundation.sql');

function read017(): string {
  return fs.readFileSync(MIGRATION_017, 'utf-8');
}

function stripSqlComments(sql: string): string {
  return sql
    .split('\n')
    .map((line) => line.replace(/--.*$/, ''))
    .join('\n');
}

function extractTableBlock(sql: string, tableName: string): string {
  const start = sql.indexOf(`CREATE TABLE IF NOT EXISTS ${tableName}`);
  assert.ok(start >= 0, `Missing CREATE TABLE IF NOT EXISTS ${tableName}`);
  const end = sql.indexOf(');', start);
  assert.ok(end > start, `Unterminated table block for ${tableName}`);
  return sql.slice(start, end + 2);
}

test('migration 017 follows sequential versioning and preserves migrations 001-016', () => {
  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => /^\d{3}_.+\.sql$/.test(f))
    .sort();
  assert.equal(files[0], '001_initial_auth.sql');
  assert.equal(files[13], '014_finance_accounting_foundation.sql');
  assert.equal(files[14], '015_payment_allocations_receipts_wallet_refunds.sql');
  assert.equal(files[15], '016_account_transfers_expenses.sql');
  assert.equal(files[16], '017_reconciliation_foundation.sql');
  assert.ok(files.length >= 17);
  files.forEach((file, idx) => {
    assert.equal(file.slice(0, 3), String(idx + 1).padStart(3, '0'));
  });
});

test('migration 017 has no destructive SQL, no transaction wrappers, and no duplicate foundation objects', () => {
  const executableSql = stripSqlComments(read017());

  assert.equal(/\bDROP\s+TABLE\b/i.test(executableSql), false);
  assert.equal(/\bDROP\s+COLUMN\b/i.test(executableSql), false);
  assert.equal(/\bDELETE\s+FROM\b/i.test(executableSql), false);
  assert.equal(/\bTRUNCATE\b/i.test(executableSql), false);
  assert.equal(/\bBEGIN\s*;/i.test(executableSql), false);
  assert.equal(/\bCOMMIT\s*;/i.test(executableSql), false);

  for (const existing of [
    'ledger_accounts',
    'fiscal_periods',
    'finance_approval_requests',
    'financial_accounts',
    'journal_entries',
    'journal_entry_lines',
    'financial_account_transactions',
    'expense_categories',
    'account_transfers',
    'expense_vouchers',
    'expense_attachments',
    'finance_sequences',
  ]) {
    const pattern = new RegExp(`CREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${existing}\\b`, 'i');
    assert.equal(pattern.test(executableSql), false, `Migration 017 must not recreate ${existing}`);
  }

  // Must not duplicate 5800 ledger account or create a native PG SEQUENCE outside finance_sequences.
  assert.equal(/INSERT\s+INTO\s+ledger_accounts/i.test(executableSql), false);
  assert.equal(/\bCREATE\s+SEQUENCE\b/i.test(executableSql), false);

  // Allowed INSERT targets only: permissions, role_permissions, finance_sequences (REC key).
  const insertTargets = [...executableSql.matchAll(/INSERT\s+INTO\s+([a-z_]+)/gi)].map((m) =>
    m[1]!.toLowerCase(),
  );
  assert.ok(insertTargets.length === 3, `Expected exactly 3 INSERT statements, found ${insertTargets.join(', ')}`);
  assert.deepEqual(insertTargets.sort(), ['finance_sequences', 'permissions', 'role_permissions']);
});

test('migration 017 creates all reconciliation tables in strict dependency order', () => {
  const sql = read017();
  const order = [
    'CREATE TABLE IF NOT EXISTS reconciliation_sessions',
    'CREATE TABLE IF NOT EXISTS reconciliation_statement_attachments',
    'CREATE TABLE IF NOT EXISTS reconciliation_statement_items',
    'CREATE TABLE IF NOT EXISTS reconciliation_matches',
    'CREATE TABLE IF NOT EXISTS reconciliation_adjustments',
  ];
  let lastIdx = -1;
  for (const marker of order) {
    const idx = sql.indexOf(marker);
    assert.ok(idx > lastIdx, `Expected "${marker}" after previous dependency.`);
    lastIdx = idx;
  }

  // REC sequence key seeded using existing finance_sequences convention.
  assert.match(sql, /INSERT\s+INTO\s+finance_sequences\s*\(seq_key,\s*last_value\)[\s\S]*'REC:'/i);
});

test('reconciliation_sessions enforces REC format, currency, exact balances, overlap guard, version, and lock', () => {
  const sql = read017();
  const block = extractTableBlock(sql, 'reconciliation_sessions');

  assert.match(block, /session_number\s+TEXT\s+NOT\s+NULL\s+UNIQUE\s+CHECK\s*\(session_number\s*~\s*'\^REC-\[0-9\]\{4\}-\[0-9\]\{6,\}\$'\)/i);
  assert.match(block, /financial_account_id\s+UUID\s+NOT\s+NULL\s+REFERENCES\s+financial_accounts\(id\)\s+ON\s+DELETE\s+RESTRICT/i);
  assert.match(block, /currency_code\s+TEXT\s+NOT\s+NULL\s+CHECK\s*\(currency_code\s*~\s*'\^\[A-Z\]\{3\}\$'\)/i);
  assert.match(block, /statement_opening_balance\s+NUMERIC\(14,\s*2\)\s+NOT\s+NULL/i);
  assert.match(block, /statement_closing_balance\s+NUMERIC\(14,\s*2\)\s+NOT\s+NULL/i);
  assert.match(block, /book_opening_balance\s+NUMERIC\(14,\s*2\)\s+NOT\s+NULL/i);
  assert.match(block, /book_closing_balance\s+NUMERIC\(14,\s*2\)\s+NOT\s+NULL/i);
  assert.match(block, /variance_amount\s+NUMERIC\(14,\s*2\)\s+GENERATED\s+ALWAYS\s+AS\s*\(statement_closing_balance\s*-\s*book_closing_balance\)\s+STORED/i);
  assert.match(block, /version\s+INTEGER\s+NOT\s+NULL\s+DEFAULT\s+1\s+CHECK\s*\(version\s*>=\s*1\)/i);
  assert.match(block, /reconciliation_sessions_period_order\s+CHECK\s*\(period_end_date\s*>=\s*period_start_date\)/i);
  assert.match(block, /reconciliation_sessions_no_self_approval/i);
  assert.match(block, /reconciliation_sessions_submitted_metadata/i);
  assert.match(block, /reconciliation_sessions_approved_metadata/i);
  assert.match(block, /reconciliation_sessions_completed_metadata/i);
  assert.match(block, /reconciliation_sessions_reopened_metadata/i);

  assert.ok(sql.includes('idx_recon_sessions_active_exact'));
  assert.ok(sql.includes('idx_recon_sessions_account_period'));
  assert.ok(sql.includes("pg_advisory_xact_lock(hashtext('school_monitor_recon:'"));
  assert.ok(sql.includes('trg_recon_sessions_guard'));
});

test('reconciliation_statement_attachments enforces 8 MB BYTEA, MIME whitelist, safe filename, and immutability', () => {
  const sql = read017();
  const block = extractTableBlock(sql, 'reconciliation_statement_attachments');

  assert.match(block, /session_id\s+UUID\s+NOT\s+NULL\s+REFERENCES\s+reconciliation_sessions\(id\)\s+ON\s+DELETE\s+RESTRICT/i);
  assert.match(block, /file_size_bytes\s+INTEGER\s+NOT\s+NULL\s+CHECK\s*\(file_size_bytes\s*>\s*0\s+AND\s+file_size_bytes\s*<=\s*8388608\)/i);
  assert.match(block, /content_bytes\s+BYTEA\s+NOT\s+NULL/i);
  assert.match(block, /checksum_sha256\s+TEXT\s+NOT\s+NULL\s+CHECK\s*\(char_length\(checksum_sha256\)\s*=\s*64\)/i);
  assert.match(block, /mime_type\s+TEXT\s+NOT\s+NULL\s+CHECK/i);
  assert.match(block, /'application\/pdf'/);
  assert.match(block, /'text\/csv'/);
  assert.match(block, /recon_attachments_filename_safe/i);
  assert.ok(sql.includes('octet_length(NEW.content_bytes) <> NEW.file_size_bytes'));
  assert.ok(sql.includes('idx_recon_attachments_session'));
  assert.ok(sql.includes('trg_recon_attachments_guard'));
});

test('reconciliation_statement_items supports nullable external references and duplicate-safe repeated rows', () => {
  const sql = read017();
  const block = extractTableBlock(sql, 'reconciliation_statement_items');

  assert.match(block, /external_reference\s+TEXT,/i);
  assert.equal(/external_reference\s+TEXT\s+NOT\s+NULL/i.test(block), false);
  assert.match(block, /signed_amount\s+NUMERIC\(14,\s*2\)\s+NOT\s+NULL\s+CHECK\s*\(signed_amount\s*<>\s*0\)/i);
  assert.match(block, /occurrence_index\s+INTEGER\s+NOT\s+NULL\s+DEFAULT\s+1\s+CHECK\s*\(occurrence_index\s*>=\s*1\)/i);
  assert.match(block, /duplicate_fingerprint\s+TEXT\s+NOT\s+NULL\s+CHECK\s*\(char_length\(duplicate_fingerprint\)\s*=\s*64\)/i);
  assert.match(block, /raw_source_json\s+JSONB\s+NOT\s+NULL/i);
  assert.ok(sql.includes('idx_recon_stmt_items_dedup'));
  assert.ok(sql.includes('idx_recon_stmt_items_session_row'));
  assert.ok(sql.includes('idx_recon_stmt_items_ext_ref'));
  assert.ok(sql.includes('trg_recon_stmt_items_guard'));
});

test('reconciliation_matches enforces 1-to-1 active uniqueness, cross-account guard, and preserved unmatch history', () => {
  const sql = read017();
  const block = extractTableBlock(sql, 'reconciliation_matches');

  assert.match(block, /statement_item_id\s+UUID\s+NOT\s+NULL\s+REFERENCES\s+reconciliation_statement_items\(id\)\s+ON\s+DELETE\s+RESTRICT/i);
  assert.match(block, /financial_account_id\s+UUID\s+NOT\s+NULL\s+REFERENCES\s+financial_accounts\(id\)\s+ON\s+DELETE\s+RESTRICT/i);
  assert.match(block, /account_transaction_id\s+UUID\s+NOT\s+NULL\s+REFERENCES\s+financial_account_transactions\(id\)\s+ON\s+DELETE\s+RESTRICT/i);
  assert.match(block, /reconciliation_matches_unmatch_metadata/i);

  assert.match(
    sql,
    /CREATE\s+UNIQUE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+idx_recon_matches_active_stmt[\s\S]*ON\s+reconciliation_matches\s*\(statement_item_id\)[\s\S]*WHERE\s+status\s*=\s*'active'/i,
  );
  assert.match(
    sql,
    /CREATE\s+UNIQUE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+idx_recon_matches_active_tx[\s\S]*ON\s+reconciliation_matches\s*\(account_transaction_id\)[\s\S]*WHERE\s+status\s*=\s*'active'/i,
  );
  assert.ok(sql.includes('v_session.financial_account_id <> NEW.financial_account_id'));
  assert.ok(sql.includes('v_tx_account_id <> NEW.financial_account_id'));
  assert.ok(sql.includes("IF OLD.status = 'unmatched' THEN"));
  assert.ok(sql.includes('trg_recon_matches_guard'));
});

test('reconciliation_adjustments links approval, journal, account transaction, and reversal lineage safely', () => {
  const sql = read017();
  const block = extractTableBlock(sql, 'reconciliation_adjustments');

  assert.match(block, /amount\s+NUMERIC\(14,\s*2\)\s+NOT\s+NULL\s+CHECK\s*\(amount\s*>\s*0\)/i);
  assert.match(block, /signed_amount\s+NUMERIC\(14,\s*2\)\s+GENERATED\s+ALWAYS\s+AS/i);
  assert.match(block, /counterpart_ledger_account_id\s+UUID\s+NOT\s+NULL\s+REFERENCES\s+ledger_accounts\(id\)\s+ON\s+DELETE\s+RESTRICT/i);
  assert.match(block, /approval_request_id\s+UUID\s+NOT\s+NULL\s+UNIQUE\s+REFERENCES\s+finance_approval_requests\(id\)\s+ON\s+DELETE\s+RESTRICT/i);
  assert.match(block, /journal_entry_id\s+UUID\s+REFERENCES\s+journal_entries\(id\)\s+ON\s+DELETE\s+RESTRICT/i);
  assert.match(block, /account_transaction_id\s+UUID\s+REFERENCES\s+financial_account_transactions\(id\)\s+ON\s+DELETE\s+RESTRICT/i);
  assert.match(block, /reversal_of_adjustment_id\s+UUID\s+REFERENCES\s+reconciliation_adjustments\(id\)\s+ON\s+DELETE\s+RESTRICT/i);
  assert.match(block, /reversal_journal_entry_id\s+UUID\s+REFERENCES\s+journal_entries\(id\)\s+ON\s+DELETE\s+RESTRICT/i);
  assert.match(block, /reconciliation_adjustments_no_self_approval/i);
  assert.match(block, /reconciliation_adjustments_no_self_reversal/i);
  assert.match(block, /reconciliation_adjustments_posted_metadata/i);
  assert.match(block, /reconciliation_adjustments_reversed_metadata/i);

  assert.ok(sql.includes('idx_recon_adj_idempotency'));
  assert.ok(sql.includes('idx_recon_adj_journal_unique'));
  assert.ok(sql.includes('idx_recon_adj_acct_tx_unique'));
  assert.ok(sql.includes('idx_recon_adj_reversal_je_unique'));
  assert.ok(sql.includes('idx_recon_adj_reversal_of_unique'));
  assert.ok(sql.includes('trg_recon_adjustments_guard'));
});

test('migration 017 extends approval request types without dropping prior types and seeds maker/checker RBAC', () => {
  const sql = read017();

  for (const existingType of [
    'refund',
    'payment_reversal',
    'allocation_reversal',
    'wallet_adjustment',
    'account_transfer',
    'expense_payment',
    'transfer_reversal',
    'expense_reversal',
    'reconciliation_adjustment',
    'waiver',
    'journal_reversal',
    'fiscal_period_reopen',
    'reconciliation_completion',
    'reconciliation_reopen',
  ]) {
    assert.ok(sql.includes(`'${existingType}'`), `Missing approval request_type '${existingType}'`);
  }

  // Ensure exactly one occurrence of 'reconciliation_adjustment' in the CHECK list.
  const checkBlock = sql.slice(
    sql.indexOf('ADD CONSTRAINT finance_approval_requests_request_type_check'),
    sql.indexOf('END $$;'),
  );
  const adjMatches = checkBlock.match(/'reconciliation_adjustment'/g) ?? [];
  assert.equal(adjMatches.length, 1);

  const grantsBlock = sql.slice(
    sql.indexOf('INSERT INTO role_permissions'),
    sql.indexOf('INSERT INTO finance_sequences'),
  );
  assert.equal(/'student'/.test(grantsBlock), false);
  assert.equal(/'parent'/.test(grantsBlock), false);

  // Accountant must be maker-only (no approve/complete/reopen).
  for (const checkerPerm of [
    'finance.reconciliation.approve',
    'finance.reconciliation.complete',
    'finance.reconciliation.reopen',
  ]) {
    assert.equal(
      new RegExp(`\\('accountant',\\s*'${checkerPerm}'\\)`).test(grantsBlock),
      false,
      `Accountant must not receive checker permission ${checkerPerm}`,
    );
  }

  // Principal must be checker-only (no create/import/match/submit).
  for (const makerPerm of [
    'finance.reconciliation.create',
    'finance.reconciliation.import',
    'finance.reconciliation.match',
    'finance.reconciliation.submit',
  ]) {
    assert.equal(
      new RegExp(`\\('principal',\\s*'${makerPerm}'\\)`).test(grantsBlock),
      false,
      `Principal must not receive maker permission ${makerPerm}`,
    );
  }
});
