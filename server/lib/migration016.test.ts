import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const MIGRATIONS_DIR = path.resolve(process.cwd(), 'server/db/migrations');
const MIGRATION_016 = path.join(MIGRATIONS_DIR, '016_account_transfers_expenses.sql');

function read016(): string {
  return fs.readFileSync(MIGRATION_016, 'utf-8');
}

function stripSqlComments(sql: string): string {
  return sql
    .split('\n')
    .map((line) => line.replace(/--.*$/, ''))
    .join('\n');
}

test('migration 016 follows sequential versioning and preserves migrations 001-015', () => {
  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => /^\d{3}_.+\.sql$/.test(f))
    .sort();
  assert.equal(files[0], '001_initial_auth.sql');
  assert.equal(files[13], '014_finance_accounting_foundation.sql');
  assert.equal(files[14], '015_payment_allocations_receipts_wallet_refunds.sql');
  assert.equal(files[15], '016_account_transfers_expenses.sql');
  assert.ok(files.length >= 16);
});

test('migration 016 contains no destructive SQL, no transaction wrappers, and no duplicate foundation tables', () => {
  const executableSql = stripSqlComments(read016());

  assert.equal(/\bDROP\s+TABLE\b/i.test(executableSql), false);
  assert.equal(/\bDROP\s+COLUMN\b/i.test(executableSql), false);
  assert.equal(/\bDELETE\s+FROM\b/i.test(executableSql), false);
  assert.equal(/\bTRUNCATE\b/i.test(executableSql), false);
  assert.equal(/\bBEGIN\s*;/i.test(executableSql), false);
  assert.equal(/\bCOMMIT\s*;/i.test(executableSql), false);

  // Must NOT recreate existing 014 foundation tables.
  for (const existing of [
    'financial_accounts',
    'financial_account_transactions',
    'ledger_accounts',
    'journal_entries',
    'journal_entry_lines',
    'finance_approval_requests',
    'fiscal_periods',
  ]) {
    const pattern = new RegExp(`CREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${existing}\\b`, 'i');
    assert.equal(pattern.test(executableSql), false, `Migration 016 must not recreate ${existing}`);
  }

  // Must only INSERT into permissions and role_permissions (no fabricated financial records).
  const insertTargets = [...executableSql.matchAll(/INSERT\s+INTO\s+([a-z_]+)/gi)].map((m) => m[1]!.toLowerCase());
  assert.ok(insertTargets.length >= 2);
  for (const target of insertTargets) {
    assert.ok(
      target === 'permissions' || target === 'role_permissions',
      `Unexpected INSERT INTO ${target} in migration 016`,
    );
  }
});

test('migration 016 creates required tables in dependency order and adds deferred journal_entry_lines link', () => {
  const sql = read016();
  const order = [
    'CREATE TABLE IF NOT EXISTS expense_categories',
    'ALTER TABLE journal_entry_lines',
    'CREATE TABLE IF NOT EXISTS account_transfers',
    'CREATE TABLE IF NOT EXISTS expense_vouchers',
    'CREATE TABLE IF NOT EXISTS expense_attachments',
  ];
  let lastIdx = -1;
  for (const marker of order) {
    const idx = sql.indexOf(marker);
    assert.ok(idx > lastIdx, `Expected "${marker}" after previous dependency.`);
    lastIdx = idx;
  }

  assert.match(sql, /ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+expense_category_id\s+UUID\s+REFERENCES\s+expense_categories\(id\)\s+ON\s+DELETE\s+RESTRICT/i);
  assert.match(sql, /idx_journal_lines_expense_category/);
});

test('migration 016 enforces account_transfers integrity, maker/checker, idempotency, and distinct accounts', () => {
  const sql = read016();
  const block = sql.slice(
    sql.indexOf('CREATE TABLE IF NOT EXISTS account_transfers'),
    sql.indexOf('CREATE UNIQUE INDEX IF NOT EXISTS idx_account_transfers_idempotency'),
  );

  assert.match(block, /transfer_number\s+TEXT\s+NOT\s+NULL\s+UNIQUE/i);
  assert.match(block, /source_account_id\s+UUID\s+NOT\s+NULL\s+REFERENCES\s+financial_accounts\(id\)/i);
  assert.match(block, /destination_account_id\s+UUID\s+NOT\s+NULL\s+REFERENCES\s+financial_accounts\(id\)/i);
  assert.match(block, /amount\s+NUMERIC\(14,\s*2\)\s+NOT\s+NULL\s+CHECK\s*\(amount\s*>\s*0\)/i);
  assert.match(block, /account_transfers_distinct_accounts\s+CHECK\s*\(source_account_id\s*<>\s*destination_account_id\)/i);
  assert.match(block, /account_transfers_no_self_approval\s+CHECK\s*\(approved_by\s+IS\s+NULL\s+OR\s+approved_by\s*<>\s*requested_by\)/i);
  assert.match(block, /approval_request_id\s+UUID\s+NOT\s+NULL\s+UNIQUE\s+REFERENCES\s+finance_approval_requests\(id\)/i);
  assert.match(block, /journal_entry_id\s+UUID\s+REFERENCES\s+journal_entries\(id\)/i);
  assert.match(block, /reversal_journal_entry_id\s+UUID\s+REFERENCES\s+journal_entries\(id\)/i);
  assert.equal(/\bcurrent_balance\b/i.test(block), false, 'account_transfers must not store a mutable balance');

  assert.ok(sql.includes('idx_account_transfers_idempotency'));
  assert.ok(sql.includes('idx_account_transfers_journal_unique'));
  assert.ok(sql.includes('idx_account_transfers_reversal_je_unique'));
  assert.ok(sql.includes('trg_account_transfers_guard'));
});

test('migration 016 enforces expense_categories ledger mapping and expense_vouchers lifecycle', () => {
  const sql = read016();

  // Expense category mapping guard: expense type, non-control, active, no DELETE.
  assert.ok(sql.includes('idx_expense_categories_code_lower'));
  assert.ok(sql.includes('idx_expense_categories_name_lower'));
  assert.ok(sql.includes("v_acc.account_type <> 'expense'"));
  assert.ok(sql.includes('IF v_acc.is_control_account THEN'));
  assert.ok(sql.includes('IF NOT v_acc.is_active THEN'));
  assert.ok(sql.includes('trg_expense_categories_guard'));

  // Expense voucher lifecycle & constraints.
  const voucherBlock = sql.slice(
    sql.indexOf('CREATE TABLE IF NOT EXISTS expense_vouchers'),
    sql.indexOf('CREATE UNIQUE INDEX IF NOT EXISTS idx_expense_vouchers_idempotency'),
  );
  assert.match(voucherBlock, /voucher_number\s+TEXT\s+NOT\s+NULL\s+UNIQUE/i);
  assert.match(voucherBlock, /amount\s+NUMERIC\(14,\s*2\)\s+NOT\s+NULL\s+CHECK\s*\(amount\s*>\s*0\)/i);
  assert.match(voucherBlock, /status\s+IN\s*\('draft',\s*'pending_approval',\s*'approved',\s*'rejected',\s*'paid',\s*'cancelled',\s*'reversed'\)/i);
  assert.match(voucherBlock, /expense_vouchers_no_self_approval/i);
  assert.match(voucherBlock, /expense_vouchers_paid_metadata/i);
  assert.match(voucherBlock, /expense_vouchers_reversed_metadata/i);
  assert.ok(sql.includes('idx_expense_vouchers_idempotency'));
  assert.ok(sql.includes('idx_expense_vouchers_journal_unique'));
  assert.ok(sql.includes('idx_expense_vouchers_payee_lower'));
  assert.ok(sql.includes('trg_expense_vouchers_guard'));
});

test('migration 016 enforces expense_attachments 8 MB BYTEA storage, safe filename, and immutability', () => {
  const sql = read016();

  assert.match(sql, /file_size_bytes\s+INTEGER\s+NOT\s+NULL\s+CHECK\s*\(file_size_bytes\s*>\s*0\s+AND\s+file_size_bytes\s*<=\s*8388608\)/i);
  assert.match(sql, /content_bytes\s+BYTEA\s+NOT\s+NULL/i);
  assert.match(sql, /checksum_sha256\s+TEXT\s+NOT\s+NULL\s+CHECK\s*\(char_length\(checksum_sha256\)\s*=\s*64\)/i);
  assert.match(sql, /expense_attachments_filename_safe/i);
  assert.ok(sql.includes('octet_length(NEW.content_bytes) <> NEW.file_size_bytes'));
  assert.ok(sql.includes('idx_expense_attachments_voucher'));
  assert.ok(sql.includes('trg_expense_attachments_guard'));
  assert.match(sql, /mime_type\s+IN\s*\('application\/pdf',\s*'image\/jpeg',\s*'image\/png',\s*'image\/webp'\)/i);
});

test('migration 016 extends approval request_type cleanly for transfer and expense reversals and grants Stage 6D RBAC', () => {
  const sql = read016();

  assert.ok(sql.includes('finance_approval_requests_request_type_check'));
  assert.ok(sql.includes("'account_transfer'"));
  assert.ok(sql.includes("'expense_payment'"));
  assert.ok(sql.includes("'transfer_reversal'"));
  assert.ok(sql.includes("'expense_reversal'"));

  for (const perm of [
    'finance.transfers.read',
    'finance.transfers.create',
    'finance.transfers.approve',
    'finance.transfers.execute',
    'finance.transfers.reverse',
    'finance.expenses.categories.manage',
    'finance.expenses.read',
    'finance.expenses.create',
    'finance.expenses.approve',
    'finance.expenses.pay',
    'finance.expenses.reverse',
    'finance.expenses.attachments.read',
    'finance.expenses.attachments.manage',
    'finance.expenses.reports.read',
  ]) {
    assert.ok(sql.includes(`'${perm}'`), `Missing permission seed ${perm}`);
  }

  // Never grant internal transfer/expense permissions to student or parent roles.
  const grantsBlock = sql.slice(
    sql.indexOf('INSERT INTO role_permissions'),
    sql.indexOf('DO $$'),
  );
  assert.equal(/'student'/.test(grantsBlock), false);
  assert.equal(/'parent'/.test(grantsBlock), false);
});
