import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const MIGRATIONS_DIR = path.resolve(process.cwd(), 'server/db/migrations');
const MIGRATION_015 = path.join(MIGRATIONS_DIR, '015_payment_allocations_receipts_wallet_refunds.sql');
const REPORTS_ROUTE = path.resolve(process.cwd(), 'server/routes/reports.routes.ts');

function read015(): string {
  return fs.readFileSync(MIGRATION_015, 'utf-8');
}

function stripSqlComments(sql: string): string {
  return sql
    .split('\n')
    .map((line) => line.replace(/--.*$/, ''))
    .join('\n');
}

test('migration 015 follows sequential versioning and preserves migrations 001-014', () => {
  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => /^\d{3}_.+\.sql$/.test(f))
    .sort();
  assert.equal(files[0], '001_initial_auth.sql');
  assert.equal(files[12], '013_stage5_integrity_and_rbac_hardening.sql');
  assert.equal(files[13], '014_finance_accounting_foundation.sql');
  assert.equal(files[14], '015_payment_allocations_receipts_wallet_refunds.sql');
  assert.equal(files.length, 15);
});

test('migration 015 respects dependency order and strict forward-only exclusions', () => {
  const sql = read015();
  const order = [
    'ALTER TABLE student_fee_invoices',
    'ALTER TABLE fee_payments',
    'CREATE TABLE IF NOT EXISTS payment_allocations',
    'CREATE TABLE IF NOT EXISTS payment_allocation_items',
    'CREATE TABLE IF NOT EXISTS receipts',
    'CREATE TABLE IF NOT EXISTS receipt_print_logs',
    'CREATE TABLE IF NOT EXISTS student_credit_wallets',
    'CREATE TABLE IF NOT EXISTS credit_wallet_transactions',
    'CREATE TABLE IF NOT EXISTS finance_refunds',
  ];
  let lastIdx = -1;
  for (const marker of order) {
    const idx = sql.indexOf(marker);
    assert.ok(idx > lastIdx, `Expected "${marker}" to appear after previous dependency.`);
    lastIdx = idx;
  }

  // Strictly forbidden destructive or premature statements (checked against executable SQL).
  const executableSql = stripSqlComments(sql);
  assert.equal(/\bDROP\s+TABLE\b/i.test(executableSql), false);
  assert.equal(/\bDROP\s+COLUMN\b/i.test(executableSql), false);
  assert.equal(/\bDELETE\s+FROM\b/i.test(executableSql), false);
  assert.equal(/\bimport_batch_id\b/i.test(executableSql), false);
  assert.equal(/\bexpense_categories\b/i.test(executableSql), false);
  assert.equal(/\bpayment_import_batches\b/i.test(executableSql), false);
  assert.equal(/\bBEGIN\s*;/i.test(executableSql), false);
  assert.equal(/\bCOMMIT\s*;/i.test(executableSql), false);
  // Must not fabricate historical inserts into GL/allocations/receipts/wallets.
  assert.equal(/\bINSERT\s+INTO\b/i.test(executableSql), false);
});

test('migration 015 preserves legacy compatibility and accounting linkage rules', () => {
  const sql = read015();

  // Nullable invoice_id on fee_payments for multi-invoice/advance payments.
  assert.ok(/ALTER\s+COLUMN\s+invoice_id\s+DROP\s+NOT\s+NULL/i.test(sql));
  // Legacy-vs-GL accounting distinction without fabricating historical journals.
  assert.ok(sql.includes("DEFAULT 'legacy_unposted'"));
  assert.ok(sql.includes("CHECK (accounting_status IN ('legacy_unposted', 'gl_posted', 'verified_legacy'))"));
  assert.ok(sql.includes('invoice_gl_posted_requires_journal'));
  assert.ok(sql.includes('fee_payments_gl_posted_requires_account_and_je'));
  // Preserves original status semantics while adding refund statuses.
  assert.ok(sql.includes("CHECK (status IN ('completed', 'partially_refunded', 'refunded', 'reversed'))"));
  // Bounded non-negative buckets without unsafe full-lifecycle sum check.
  assert.ok(sql.includes('fee_payments_buckets_nonneg_bounded'));
});

test('migration 015 enforces FK, uniqueness, idempotency, immutability, and reversal rules', () => {
  const sql = read015();

  // Duplicate receipt prevention & dual types.
  assert.ok(sql.includes("CHECK (receipt_type IN ('student_guardian', 'institutional_office'))"));
  assert.ok(sql.includes('idx_receipts_active_payment_type'));
  assert.ok(/ON\s+receipts\s*\(payment_id,\s*receipt_type\)\s*WHERE\s+status\s*=\s*'active'/i.test(sql));
  assert.ok(sql.includes('idx_receipt_print_logs_copy_unique'));

  // One wallet per student & no mutable balance column.
  const walletBlock = sql.slice(
    sql.indexOf('CREATE TABLE IF NOT EXISTS student_credit_wallets'),
    sql.indexOf('CREATE INDEX IF NOT EXISTS idx_student_credit_wallets_status'),
  );
  assert.ok(/student_id\s+UUID\s+NOT\s+NULL\s+UNIQUE\s+REFERENCES\s+students\(id\)/i.test(walletBlock));
  assert.equal(/\bbalance\b/i.test(walletBlock), false);

  // Idempotency unique partial indexes across all financial tables.
  for (const idx of [
    'idx_fee_payments_idempotency_key',
    'idx_payment_allocations_idempotency',
    'idx_receipts_idempotency_key',
    'idx_wallet_tx_idempotency',
    'idx_finance_refunds_idempotency',
  ]) {
    assert.ok(sql.includes(idx), `Missing idempotency index ${idx}`);
  }

  // Reversal & positive/signed amount constraints.
  assert.ok(sql.includes('idx_payment_allocations_reversal_je'));
  assert.ok(sql.includes('idx_wallet_tx_single_reversal'));
  assert.ok(sql.includes('wallet_tx_no_self_reversal'));
  assert.ok(sql.includes('wallet_tx_reversal_requires_original'));
  assert.ok(sql.includes('wallet_tx_signed_amount'));
  assert.ok(sql.includes('total_allocated_amount NUMERIC(14, 2) NOT NULL CHECK (total_allocated_amount > 0)'));
  assert.ok(sql.includes('allocated_amount NUMERIC(14, 2) NOT NULL CHECK (allocated_amount > 0)'));
  assert.ok(sql.includes('refund_amount NUMERIC(14, 2) NOT NULL CHECK (refund_amount > 0)'));

  // Maker/checker self-approval guard on refunds and reuse of finance_approval_requests.
  assert.ok(sql.includes('refund_no_self_approval'));
  assert.ok(sql.includes('approval_request_id UUID NOT NULL UNIQUE REFERENCES finance_approval_requests(id)'));
  assert.equal(/CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+finance_approval_requests/i.test(sql), false);

  // Immutability / integrity triggers.
  for (const trg of [
    'trg_fee_invoices_accounting_guard',
    'trg_fee_payments_guard',
    'trg_payment_allocations_guard',
    'trg_payment_alloc_items_guard',
    'trg_receipts_guard',
    'trg_receipt_print_logs_immutable',
    'trg_student_credit_wallets_guard',
    'trg_wallet_tx_insert_guard',
    'trg_wallet_tx_immutable',
    'trg_finance_refunds_guard',
  ]) {
    assert.ok(sql.includes(trg), `Missing trigger ${trg}`);
  }

  // Cross-student allocation & refund guards inside trigger functions.
  assert.ok(sql.includes('Cross-student allocation forbidden'));
  assert.ok(sql.includes('Cross-student allocation item forbidden'));
  assert.ok(sql.includes('Cross-student refund forbidden'));
  assert.ok(sql.includes('Wallet transaction student mismatch'));

  // Reuse of existing 014 append-only trigger function.
  assert.ok(sql.includes('EXECUTE FUNCTION prevent_append_only_gl_mutation()'));

  // Balance view derived from transactions.
  assert.ok(sql.includes('CREATE OR REPLACE VIEW v_student_credit_wallet_balances'));
  assert.ok(sql.includes('CREATE OR REPLACE VIEW v_invoice_item_allocation_totals'));
});

test('reports.routes.ts uses LEFT JOIN for nullable fee_payments.invoice_id', () => {
  const src = fs.readFileSync(REPORTS_ROUTE, 'utf-8');
  assert.equal(/INNER\s+JOIN\s+student_fee_invoices\s+i\s+ON\s+i\.id\s*=\s*p\.invoice_id/i.test(src), false);
  assert.ok(/LEFT\s+JOIN\s+student_fee_invoices\s+i\s+ON\s+i\.id\s*=\s*p\.invoice_id/i.test(src));
});
