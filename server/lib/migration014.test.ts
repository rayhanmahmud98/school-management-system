import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const MIGRATIONS_DIR = path.resolve(process.cwd(), 'server/db/migrations');
const MIGRATION_014 = path.join(MIGRATIONS_DIR, '014_finance_accounting_foundation.sql');

test('migration 014 respects Stage 6A addendum dependency boundaries and exclusions', () => {
  const sql = fs.readFileSync(MIGRATION_014, 'utf-8');

  // Verify table creation order respects FK dependencies.
  const order = [
    'CREATE TABLE IF NOT EXISTS ledger_accounts',
    'ALTER TABLE fee_categories',
    'CREATE TABLE IF NOT EXISTS fiscal_periods',
    'CREATE TABLE IF NOT EXISTS finance_approval_requests',
    'CREATE TABLE IF NOT EXISTS financial_accounts',
    'CREATE TABLE IF NOT EXISTS journal_entries',
    'CREATE TABLE IF NOT EXISTS journal_entry_lines',
    'CREATE TABLE IF NOT EXISTS financial_account_transactions',
  ];
  let lastIndex = -1;
  for (const marker of order) {
    const idx = sql.indexOf(marker);
    assert.ok(idx > lastIndex, `Expected "${marker}" to appear after previous dependency.`);
    lastIndex = idx;
  }

  // Must NOT reference future migration 016 tables or alter fee_payments.
  assert.equal(/REFERENCES\s+expense_categories/i.test(sql), false);
  assert.equal(/REFERENCES\s+payment_import_batches/i.test(sql), false);
  assert.equal(/ALTER\s+TABLE\s+fee_payments/i.test(sql), false);
  assert.equal(/ALTER\s+TABLE\s+student_fee_invoices/i.test(sql), false);
  assert.equal(/CREATE\s+EXTENSION.*btree_gist/i.test(sql), false);

  // Required DB-level safeguards.
  assert.ok(sql.includes('CHECK (decided_by IS NULL OR decided_by <> requested_by)'));
  assert.ok(sql.includes('DEFERRABLE INITIALLY DEFERRED'));
  assert.ok(sql.includes('pg_advisory_xact_lock'));
  assert.ok(sql.includes('idx_journal_entries_single_reversal'));
  assert.ok(sql.includes("('4040', 'Transport Revenue'"));
  assert.ok(sql.includes("('4050', 'Library Fines Revenue'"));
  assert.ok(sql.includes("('3000', 'Institutional Opening Equity'"));
  assert.ok(sql.includes('v_financial_account_balances'));
});

test('all migrations 001-014 exist with unique sequential version prefixes', () => {
  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => /^\d{3}_.+\.sql$/.test(f))
    .sort();
  assert.ok(files.length >= 14);
  assert.equal(files[0], '001_initial_auth.sql');
  assert.equal(files[12], '013_stage5_integrity_and_rbac_hardening.sql');
  assert.equal(files[13], '014_finance_accounting_foundation.sql');
});
