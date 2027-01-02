-- Module 12 / Stage 6G Part 2: Guarded Legacy Financial Cutover Execution Engine.
-- Forward-only migration: preserves migrations 001-019 and ALL historical operational
-- financial records untouched.
--
-- Scope (Schema ONLY — NO historical records migrated or posted in this migration):
--   - Extends financial_account_transactions.source_type CHECK with 'legacy_bridge'
--     (preserving all 10 existing types from migration 014 verbatim)
--   - legacy_cutover_backup_attestations: immutable operator backup declarations
--   - legacy_cutover_executions: guarded execution lifecycle, approval/attestation/
--     fingerprint binding, idempotency, concurrency guards, and audit history
--   - legacy_cutover_execution_entries: immutable source-to-journal & account-tx traceability
--
-- NOTE: A backup attestation records an operator's declaration only. It does NOT
-- independently prove that a backup is valid, complete, or restorable.
-- IMPORTANT: Do NOT execute against production without a verified backup and staging dry run.

-- =============================================================================
-- 1. EXTEND financial_account_transactions.source_type CHECK
--    Preserves all 10 existing source types from migration 014 verbatim.
--    Adds 'legacy_bridge' for traceable physical account bridge postings.
-- =============================================================================

DO $$
DECLARE
  v_conname TEXT;
BEGIN
  FOR v_conname IN
    SELECT con.conname
    FROM pg_constraint con
    INNER JOIN pg_attribute att
      ON att.attrelid = con.conrelid
     AND att.attnum = ANY (con.conkey)
    WHERE con.conrelid = 'financial_account_transactions'::regclass
      AND con.contype = 'c'
      AND att.attname = 'source_type'
  LOOP
    EXECUTE format('ALTER TABLE financial_account_transactions DROP CONSTRAINT %I', v_conname);
  END LOOP;

  ALTER TABLE financial_account_transactions
    ADD CONSTRAINT financial_account_transactions_source_type_check
    CHECK (
      source_type IN (
        'opening_balance',
        'payment',
        'payment_reversal',
        'refund',
        'transfer_out',
        'transfer_in',
        'transfer_reversal',
        'expense_payment',
        'expense_reversal',
        'reconciliation_adj',
        'legacy_bridge'
      )
    );
END $$;

-- =============================================================================
-- 2. BACKUP ATTESTATIONS (legacy_cutover_backup_attestations)
--    Append-only operator declarations recorded before guarded execution.
--    Server determines attested_by from session and attested_at from NOW().
-- =============================================================================

CREATE TABLE IF NOT EXISTS legacy_cutover_backup_attestations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id UUID NOT NULL REFERENCES legacy_cutover_batches(id) ON DELETE RESTRICT,
  backup_reference TEXT NOT NULL CHECK (
    char_length(btrim(backup_reference)) >= 3
    AND char_length(backup_reference) <= 200
  ),
  backup_verified_confirmed BOOLEAN NOT NULL CHECK (backup_verified_confirmed = TRUE),
  attestation_note TEXT CHECK (
    attestation_note IS NULL OR char_length(attestation_note) <= 500
  ),
  declaration_text TEXT NOT NULL CHECK (char_length(btrim(declaration_text)) >= 20),
  attested_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  attested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ip_address TEXT CHECK (ip_address IS NULL OR char_length(ip_address) <= 128),
  user_agent TEXT CHECK (user_agent IS NULL OR char_length(user_agent) <= 512),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_cutover_backup_attestations_batch_time
  ON legacy_cutover_backup_attestations (batch_id, attested_at DESC);

CREATE INDEX IF NOT EXISTS idx_cutover_backup_attestations_user
  ON legacy_cutover_backup_attestations (attested_by, attested_at DESC);

CREATE OR REPLACE FUNCTION prevent_legacy_cutover_append_only_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION '% records are immutable audit history and cannot be updated or deleted.', TG_TABLE_NAME
    USING ERRCODE = '55000';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_legacy_cutover_backup_attestations_immutable ON legacy_cutover_backup_attestations;
CREATE TRIGGER trg_legacy_cutover_backup_attestations_immutable
  BEFORE UPDATE OR DELETE ON legacy_cutover_backup_attestations
  FOR EACH ROW EXECUTE FUNCTION prevent_legacy_cutover_append_only_mutation();

-- =============================================================================
-- 3. GUARDED EXECUTION HISTORY (legacy_cutover_executions)
--    Tracks every cutover execution attempt with approval consumption binding,
--    preview/execution fingerprint verification, idempotency, and maker/checker/
--    executor separation (no administrator bypass).
-- =============================================================================

CREATE TABLE IF NOT EXISTS legacy_cutover_executions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id UUID NOT NULL REFERENCES legacy_cutover_batches(id) ON DELETE RESTRICT,
  approval_request_id UUID NOT NULL REFERENCES finance_approval_requests(id) ON DELETE RESTRICT,
  backup_attestation_id UUID NOT NULL REFERENCES legacy_cutover_backup_attestations(id) ON DELETE RESTRICT,
  approved_preview_fingerprint CHAR(64) NOT NULL CHECK (approved_preview_fingerprint ~ '^[0-9a-f]{64}$'),
  execution_fingerprint CHAR(64) NOT NULL CHECK (execution_fingerprint ~ '^[0-9a-f]{64}$'),
  idempotency_key TEXT NOT NULL CHECK (
    char_length(btrim(idempotency_key)) >= 8
    AND char_length(idempotency_key) <= 160
  ),
  status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed')),
  currency_code CHAR(3) NOT NULL DEFAULT 'BDT' CHECK (currency_code ~ '^[A-Z]{3}$'),
  executed_source_count INTEGER NOT NULL DEFAULT 0 CHECK (executed_source_count >= 0),
  opening_balance_count INTEGER NOT NULL DEFAULT 0 CHECK (opening_balance_count >= 0),
  skipped_count INTEGER NOT NULL DEFAULT 0 CHECK (skipped_count >= 0),
  blocked_count INTEGER NOT NULL DEFAULT 0 CHECK (blocked_count >= 0),
  journal_entries_created INTEGER NOT NULL DEFAULT 0 CHECK (journal_entries_created >= 0),
  account_transactions_created INTEGER NOT NULL DEFAULT 0 CHECK (account_transactions_created >= 0),
  total_debit_posted NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (total_debit_posted >= 0),
  total_credit_posted NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (total_credit_posted >= 0),
  requested_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  executed_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  failure_code TEXT CHECK (failure_code IS NULL OR char_length(failure_code) <= 100),
  failure_summary TEXT CHECK (failure_summary IS NULL OR char_length(failure_summary) <= 500),
  execution_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT legacy_cutover_exec_no_self_approval CHECK (approved_by <> requested_by),
  CONSTRAINT legacy_cutover_exec_distinct_executor CHECK (executed_by <> approved_by),
  CONSTRAINT legacy_cutover_exec_completed_balanced CHECK (
    status <> 'completed'
    OR (
      total_debit_posted = total_credit_posted
      AND completed_at IS NOT NULL
      AND approved_preview_fingerprint = execution_fingerprint
      AND blocked_count = 0
    )
  ),
  CONSTRAINT legacy_cutover_exec_failed_timestamp CHECK (
    status <> 'failed' OR completed_at IS NOT NULL
  ),
  CONSTRAINT legacy_cutover_exec_idempotency_unique UNIQUE (idempotency_key)
);

-- Prevents executing the same cutover batch successfully more than once.
CREATE UNIQUE INDEX IF NOT EXISTS idx_legacy_cutover_executions_completed_batch_unique
  ON legacy_cutover_executions (batch_id)
  WHERE status = 'completed';

-- Prevents concurrent running executions for the same cutover batch.
CREATE UNIQUE INDEX IF NOT EXISTS idx_legacy_cutover_executions_running_batch_unique
  ON legacy_cutover_executions (batch_id)
  WHERE status = 'running';

-- Prevents reusing an approval request after a successful execution.
-- Failed executions do NOT consume approval.
CREATE UNIQUE INDEX IF NOT EXISTS idx_legacy_cutover_executions_completed_approval_unique
  ON legacy_cutover_executions (approval_request_id)
  WHERE status = 'completed';

CREATE INDEX IF NOT EXISTS idx_legacy_cutover_executions_batch_started
  ON legacy_cutover_executions (batch_id, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_legacy_cutover_executions_approval
  ON legacy_cutover_executions (approval_request_id, started_at DESC);

CREATE OR REPLACE FUNCTION guard_legacy_cutover_execution_mutation()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'legacy_cutover_executions records are immutable audit history and cannot be deleted.'
      USING ERRCODE = '55000';
  END IF;

  IF OLD.status IN ('completed', 'failed') THEN
    RAISE EXCEPTION 'Execution record in terminal status % is permanently immutable.', OLD.status
      USING ERRCODE = '55000';
  END IF;

  IF NEW.batch_id IS DISTINCT FROM OLD.batch_id
     OR NEW.approval_request_id IS DISTINCT FROM OLD.approval_request_id
     OR NEW.backup_attestation_id IS DISTINCT FROM OLD.backup_attestation_id
     OR NEW.approved_preview_fingerprint IS DISTINCT FROM OLD.approved_preview_fingerprint
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.currency_code IS DISTINCT FROM OLD.currency_code
     OR NEW.requested_by IS DISTINCT FROM OLD.requested_by
     OR NEW.approved_by IS DISTINCT FROM OLD.approved_by
     OR NEW.executed_by IS DISTINCT FROM OLD.executed_by
     OR NEW.started_at IS DISTINCT FROM OLD.started_at
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Binding identity fields on legacy_cutover_executions cannot be modified.'
      USING ERRCODE = '55000';
  END IF;

  IF NEW.approved_by = NEW.requested_by THEN
    RAISE EXCEPTION 'Self-approval is forbidden on legacy_cutover_executions.'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.executed_by = NEW.approved_by THEN
    RAISE EXCEPTION 'Executing user must differ from approving user on legacy_cutover_executions.'
      USING ERRCODE = '23514';
  END IF;

  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_legacy_cutover_executions_guard ON legacy_cutover_executions;
CREATE TRIGGER trg_legacy_cutover_executions_guard
  BEFORE UPDATE OR DELETE ON legacy_cutover_executions
  FOR EACH ROW EXECUTE FUNCTION guard_legacy_cutover_execution_mutation();

-- =============================================================================
-- 4. DURABLE SOURCE-TO-JOURNAL TRACEABILITY (legacy_cutover_execution_entries)
--    Immutable row-level mapping linking every cutover execution outcome to its
--    original source record, journal entry, financial-account transaction, and
--    approval reference.
-- =============================================================================

CREATE TABLE IF NOT EXISTS legacy_cutover_execution_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  execution_id UUID NOT NULL REFERENCES legacy_cutover_executions(id) ON DELETE RESTRICT,
  batch_id UUID NOT NULL REFERENCES legacy_cutover_batches(id) ON DELETE RESTRICT,
  cutover_row_id UUID REFERENCES legacy_cutover_rows(id) ON DELETE RESTRICT,
  opening_balance_id UUID REFERENCES legacy_opening_balances(id) ON DELETE RESTRICT,
  source_table TEXT NOT NULL CHECK (
    source_table IN (
      'student_fee_invoices',
      'fee_payments',
      'fee_waivers',
      'payment_allocations',
      'student_credit_wallets',
      'finance_refunds',
      'financial_accounts',
      'legacy_opening_balances'
    )
  ),
  source_record_id UUID NOT NULL,
  source_record_type TEXT NOT NULL CHECK (
    source_record_type IN (
      'student_fee_invoice',
      'fee_payment',
      'fee_waiver',
      'payment_allocation',
      'student_credit_wallet',
      'finance_refund',
      'financial_account'
    )
  ),
  classification TEXT NOT NULL CHECK (
    classification IN (
      'eligible_row_level_bridge',
      'opening_balance_required',
      'already_gl_posted',
      'ineligible_missing_source_data',
      'duplicate_source_record',
      'requires_manual_review'
    )
  ),
  source_amount NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (source_amount >= 0),
  currency_code CHAR(3) NOT NULL DEFAULT 'BDT' CHECK (currency_code ~ '^[A-Z]{3}$'),
  source_fingerprint CHAR(64) NOT NULL CHECK (source_fingerprint ~ '^[0-9a-f]{64}$'),
  source_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  journal_entry_id UUID REFERENCES journal_entries(id) ON DELETE RESTRICT,
  journal_entry_number TEXT,
  financial_account_transaction_id UUID REFERENCES financial_account_transactions(id) ON DELETE RESTRICT,
  approval_request_id UUID NOT NULL REFERENCES finance_approval_requests(id) ON DELETE RESTRICT,
  executed_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  executed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  entry_status TEXT NOT NULL CHECK (
    entry_status IN (
      'posted',
      'opening_balance_posted',
      'skipped_already_posted',
      'skipped_duplicate',
      'blocked'
    )
  ),
  status_reason TEXT CHECK (status_reason IS NULL OR char_length(status_reason) <= 500),
  CONSTRAINT legacy_cutover_exec_entry_posted_requires_je CHECK (
    entry_status NOT IN ('posted', 'opening_balance_posted')
    OR journal_entry_id IS NOT NULL
  )
);

-- Globally prevents executing/posting the same source table + primary key twice.
CREATE UNIQUE INDEX IF NOT EXISTS idx_cutover_exec_entries_posted_source_unique
  ON legacy_cutover_execution_entries (source_table, source_record_id)
  WHERE entry_status IN ('posted', 'opening_balance_posted');

-- Globally prevents executing/posting duplicate source fingerprints twice.
CREATE UNIQUE INDEX IF NOT EXISTS idx_cutover_exec_entries_posted_fingerprint_unique
  ON legacy_cutover_execution_entries (source_fingerprint)
  WHERE entry_status IN ('posted', 'opening_balance_posted');

-- Globally prevents posting an opening balance record more than once.
CREATE UNIQUE INDEX IF NOT EXISTS idx_cutover_exec_entries_posted_ob_unique
  ON legacy_cutover_execution_entries (opening_balance_id)
  WHERE opening_balance_id IS NOT NULL AND entry_status = 'opening_balance_posted';

CREATE INDEX IF NOT EXISTS idx_cutover_exec_entries_execution
  ON legacy_cutover_execution_entries (execution_id, entry_status);

CREATE INDEX IF NOT EXISTS idx_cutover_exec_entries_batch
  ON legacy_cutover_execution_entries (batch_id, source_table, source_record_id);

CREATE INDEX IF NOT EXISTS idx_cutover_exec_entries_journal
  ON legacy_cutover_execution_entries (journal_entry_id)
  WHERE journal_entry_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_cutover_exec_entries_fin_acct_tx
  ON legacy_cutover_execution_entries (financial_account_transaction_id)
  WHERE financial_account_transaction_id IS NOT NULL;

DROP TRIGGER IF EXISTS trg_legacy_cutover_execution_entries_immutable ON legacy_cutover_execution_entries;
CREATE TRIGGER trg_legacy_cutover_execution_entries_immutable
  BEFORE UPDATE OR DELETE ON legacy_cutover_execution_entries
  FOR EACH ROW EXECUTE FUNCTION prevent_legacy_cutover_append_only_mutation();
