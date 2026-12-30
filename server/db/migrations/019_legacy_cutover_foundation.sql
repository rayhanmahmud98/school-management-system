-- Module 12 / Stage 6G Part 1: Legacy Financial Cutover Foundation.
-- Forward-only migration: preserves migrations 001-018 and ALL historical invoices, payments,
-- waivers, allocations, wallets, refunds, accounts, and journal entries untouched.
--
-- Scope (Foundation ONLY — NO historical records migrated or posted in this migration):
--   - Granular RBAC permissions (finance.cutover.read / manage / approve / execute)
--   - Sequence keys 'CUT:YYYY' (CUT-YYYY-000001) and 'OBC:YYYY' (OBC-YYYY-000001)
--   - Extends finance_approval_requests.request_type CHECK with 'legacy_cutover' & 'cutover_opening_balance'
--   - Dedicated legacy_cutover_batches, legacy_cutover_rows, and legacy_opening_balances tables
--   - Strict DB-level immutability triggers, maker/checker self-approval guards,
--     no-unexplained-variance constraints, and duplicate migration prevention indexes
--
-- IMPORTANT: Do NOT execute against production without a verified backup and staging dry run.

-- =============================================================================
-- 1. GRANULAR STAGE 6G CUTOVER RBAC PERMISSIONS & DEFAULT ROLE GRANTS
--    (Students and parents are NEVER granted cutover permissions.)
-- =============================================================================

INSERT INTO permissions (code, module, display_name, description) VALUES
  ('finance.cutover.read', 'Finance', 'View legacy cutover', 'Inspect legacy cutover dry-run previews, row classifications, opening balance records, and reconciliation summaries.'),
  ('finance.cutover.manage', 'Finance', 'Manage legacy cutover', 'Create read-only cutover previews, prepare opening balance drafts, submit cutover approval requests, and cancel unprocessed drafts.'),
  ('finance.cutover.approve', 'Finance', 'Approve legacy cutover', 'Independently approve or reject maker/checker legacy cutover batches and opening balance records submitted by another user.'),
  ('finance.cutover.execute', 'Finance', 'Execute approved legacy cutover', 'Execute an already-approved and reconciled legacy cutover batch into the General Ledger.')
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (role_code, permission_code) VALUES
  -- admin: full scope (still strictly blocked from self-approval by DB constraints & trigger)
  ('admin', 'finance.cutover.read'),
  ('admin', 'finance.cutover.manage'),
  ('admin', 'finance.cutover.approve'),
  ('admin', 'finance.cutover.execute'),
  -- principal: oversight read and independent checker approval
  ('principal', 'finance.cutover.read'),
  ('principal', 'finance.cutover.approve'),
  -- accountant: prepare dry-run previews and submit maker requests (cannot approve or execute)
  ('accountant', 'finance.cutover.read'),
  ('accountant', 'finance.cutover.manage')
ON CONFLICT (role_code, permission_code) DO NOTHING;

-- =============================================================================
-- 2. CUTOVER SEQUENCE KEYS (existing finance_sequences convention)
-- =============================================================================

INSERT INTO finance_sequences (seq_key, last_value) VALUES
  ('CUT:' || TO_CHAR(NOW() AT TIME ZONE 'Asia/Dhaka', 'YYYY'), 0),
  ('OBC:' || TO_CHAR(NOW() AT TIME ZONE 'Asia/Dhaka', 'YYYY'), 0)
ON CONFLICT (seq_key) DO NOTHING;

-- =============================================================================
-- 3. EXTEND finance_approval_requests.request_type CHECK
--    Preserves all 14 existing types from migrations 014, 016, and 017 verbatim.
--    Adds 'legacy_cutover' and 'cutover_opening_balance'.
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
    WHERE con.conrelid = 'finance_approval_requests'::regclass
      AND con.contype = 'c'
      AND att.attname = 'request_type'
  LOOP
    EXECUTE format('ALTER TABLE finance_approval_requests DROP CONSTRAINT %I', v_conname);
  END LOOP;

  ALTER TABLE finance_approval_requests
    ADD CONSTRAINT finance_approval_requests_request_type_check
    CHECK (
      request_type IN (
        'refund',
        'payment_reversal',
        'allocation_reversal',
        'wallet_adjustment',
        'account_transfer',
        'expense_payment',
        'transfer_reversal',
        'expense_reversal',
        'reconciliation_adjustment',
        'reconciliation_completion',
        'reconciliation_reopen',
        'waiver',
        'journal_reversal',
        'fiscal_period_reopen',
        'legacy_cutover',
        'cutover_opening_balance'
      )
    );
END $$;

-- =============================================================================
-- 4. LEGACY CUTOVER BATCHES (legacy_cutover_batches)
--    Tracks dry-run previews, reconciliation totals, maker/checker approval,
--    concurrency guards, and execution history without altering legacy tables.
-- =============================================================================

CREATE TABLE IF NOT EXISTS legacy_cutover_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_number TEXT NOT NULL UNIQUE CHECK (batch_number ~ '^CUT-[0-9]{4}-[0-9]{6,}$'),
  cutover_type TEXT NOT NULL CHECK (
    cutover_type IN (
      'comprehensive_dry_run',
      'invoices_row_bridge',
      'payments_row_bridge',
      'waivers_row_bridge',
      'allocations_row_bridge',
      'opening_balance_receivables',
      'opening_balance_unallocated',
      'opening_balance_wallet',
      'opening_balance_refund_liability',
      'opening_balance_financial_accounts'
    )
  ),
  source_module TEXT NOT NULL DEFAULT 'fees_finance',
  source_table TEXT NOT NULL CHECK (
    source_table IN (
      'multiple',
      'student_fee_invoices',
      'fee_payments',
      'fee_waivers',
      'payment_allocations',
      'student_credit_wallets',
      'finance_refunds',
      'financial_accounts'
    )
  ),
  target_accounting_scope TEXT NOT NULL CHECK (
    target_accounting_scope IN ('dry_run_only', 'gl_posted', 'opening_balance')
  ),
  cutover_date DATE NOT NULL,
  fiscal_period_id UUID REFERENCES fiscal_periods(id) ON DELETE RESTRICT,
  academic_year_id UUID REFERENCES academic_years(id) ON DELETE RESTRICT,
  source_period_start DATE,
  source_period_end DATE,
  status TEXT NOT NULL DEFAULT 'previewed' CHECK (
    status IN (
      'draft',
      'previewed',
      'pending_approval',
      'approved',
      'executing',
      'completed',
      'failed',
      'rejected',
      'cancelled'
    )
  ),
  -- Deterministic classification counts
  total_rows INTEGER NOT NULL DEFAULT 0,
  eligible_rows INTEGER NOT NULL DEFAULT 0,
  opening_balance_rows INTEGER NOT NULL DEFAULT 0,
  already_posted_rows INTEGER NOT NULL DEFAULT 0,
  ineligible_rows INTEGER NOT NULL DEFAULT 0,
  duplicate_rows INTEGER NOT NULL DEFAULT 0,
  manual_review_rows INTEGER NOT NULL DEFAULT 0,
  -- Execution outcome counts
  migrated_rows INTEGER NOT NULL DEFAULT 0,
  skipped_rows INTEGER NOT NULL DEFAULT 0,
  failed_rows INTEGER NOT NULL DEFAULT 0,
  -- Exact reconciliation totals
  source_total_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  proposed_debit_total NUMERIC(14, 2) NOT NULL DEFAULT 0,
  proposed_credit_total NUMERIC(14, 2) NOT NULL DEFAULT 0,
  opening_balance_total NUMERIC(14, 2) NOT NULL DEFAULT 0,
  variance_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  is_reconciled BOOLEAN NOT NULL DEFAULT FALSE,
  reconciliation_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  idempotency_key TEXT,
  approval_request_id UUID UNIQUE REFERENCES finance_approval_requests(id) ON DELETE RESTRICT,
  failure_reason TEXT,
  requested_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  executed_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  previewed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  approved_at TIMESTAMPTZ,
  executed_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT legacy_cutover_batches_period_order CHECK (
    source_period_start IS NULL OR source_period_end IS NULL OR source_period_end >= source_period_start
  ),
  CONSTRAINT legacy_cutover_batches_counts_nonneg CHECK (
    total_rows >= 0
    AND eligible_rows >= 0
    AND opening_balance_rows >= 0
    AND already_posted_rows >= 0
    AND ineligible_rows >= 0
    AND duplicate_rows >= 0
    AND manual_review_rows >= 0
    AND migrated_rows >= 0
    AND skipped_rows >= 0
    AND failed_rows >= 0
  ),
  CONSTRAINT legacy_cutover_batches_counts_sum CHECK (
    total_rows = eligible_rows
               + opening_balance_rows
               + already_posted_rows
               + ineligible_rows
               + duplicate_rows
               + manual_review_rows
  ),
  CONSTRAINT legacy_cutover_batches_amounts_nonneg CHECK (
    source_total_amount >= 0
    AND proposed_debit_total >= 0
    AND proposed_credit_total >= 0
    AND opening_balance_total >= 0
  ),
  CONSTRAINT legacy_cutover_batches_reconciled_invariant CHECK (
    NOT is_reconciled
    OR (
      variance_amount = 0
      AND proposed_debit_total = proposed_credit_total
      AND manual_review_rows = 0
    )
  ),
  CONSTRAINT legacy_cutover_batches_no_self_approval CHECK (
    approved_by IS NULL OR approved_by <> requested_by
  ),
  CONSTRAINT legacy_cutover_batches_approval_requires_reconciled CHECK (
    status NOT IN ('pending_approval', 'approved', 'executing', 'completed')
    OR is_reconciled = TRUE
  ),
  CONSTRAINT legacy_cutover_batches_executed_requires_approval CHECK (
    status NOT IN ('approved', 'executing', 'completed')
    OR (approval_request_id IS NOT NULL AND approved_by IS NOT NULL AND approved_at IS NOT NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_legacy_cutover_batches_idempotency
  ON legacy_cutover_batches (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- Prevent concurrent active cutover runs for the exact same scope and cutover date.
CREATE UNIQUE INDEX IF NOT EXISTS idx_legacy_cutover_batches_active_scope_unique
  ON legacy_cutover_batches (cutover_type, source_table, cutover_date)
  WHERE status IN ('pending_approval', 'approved', 'executing');

-- Prevent completing the exact same cutover scope and date twice.
CREATE UNIQUE INDEX IF NOT EXISTS idx_legacy_cutover_batches_completed_scope_unique
  ON legacy_cutover_batches (cutover_type, source_table, cutover_date)
  WHERE status = 'completed';

CREATE INDEX IF NOT EXISTS idx_legacy_cutover_batches_status_created
  ON legacy_cutover_batches (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_legacy_cutover_batches_date
  ON legacy_cutover_batches (cutover_date DESC);

CREATE OR REPLACE FUNCTION guard_legacy_cutover_batch_mutation()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'legacy_cutover_batches records are immutable audit history and cannot be deleted.'
      USING ERRCODE = '55000';
  END IF;

  IF NEW.batch_number IS DISTINCT FROM OLD.batch_number
     OR NEW.cutover_type IS DISTINCT FROM OLD.cutover_type
     OR NEW.source_module IS DISTINCT FROM OLD.source_module
     OR NEW.source_table IS DISTINCT FROM OLD.source_table
     OR NEW.target_accounting_scope IS DISTINCT FROM OLD.target_accounting_scope
     OR NEW.cutover_date IS DISTINCT FROM OLD.cutover_date
     OR NEW.fiscal_period_id IS DISTINCT FROM OLD.fiscal_period_id
     OR NEW.academic_year_id IS DISTINCT FROM OLD.academic_year_id
     OR NEW.total_rows IS DISTINCT FROM OLD.total_rows
     OR NEW.eligible_rows IS DISTINCT FROM OLD.eligible_rows
     OR NEW.opening_balance_rows IS DISTINCT FROM OLD.opening_balance_rows
     OR NEW.already_posted_rows IS DISTINCT FROM OLD.already_posted_rows
     OR NEW.ineligible_rows IS DISTINCT FROM OLD.ineligible_rows
     OR NEW.duplicate_rows IS DISTINCT FROM OLD.duplicate_rows
     OR NEW.manual_review_rows IS DISTINCT FROM OLD.manual_review_rows
     OR NEW.source_total_amount IS DISTINCT FROM OLD.source_total_amount
     OR NEW.proposed_debit_total IS DISTINCT FROM OLD.proposed_debit_total
     OR NEW.proposed_credit_total IS DISTINCT FROM OLD.proposed_credit_total
     OR NEW.opening_balance_total IS DISTINCT FROM OLD.opening_balance_total
     OR NEW.variance_amount IS DISTINCT FROM OLD.variance_amount
     OR NEW.is_reconciled IS DISTINCT FROM OLD.is_reconciled
     OR NEW.requested_by IS DISTINCT FROM OLD.requested_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Core immutable fields of legacy_cutover_batches cannot be modified after preview.'
      USING ERRCODE = '55000';
  END IF;

  IF OLD.approval_request_id IS NOT NULL
     AND NEW.approval_request_id IS DISTINCT FROM OLD.approval_request_id THEN
    RAISE EXCEPTION 'legacy_cutover_batches.approval_request_id cannot be changed once linked.'
      USING ERRCODE = '55000';
  END IF;

  IF OLD.status IN ('completed', 'rejected', 'cancelled')
     AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'legacy_cutover_batches in terminal status % cannot transition to %.', OLD.status, NEW.status
      USING ERRCODE = '55000';
  END IF;

  IF NEW.approved_by IS NOT NULL AND NEW.approved_by = OLD.requested_by THEN
    RAISE EXCEPTION 'Self-approval is forbidden on legacy_cutover_batches.'
      USING ERRCODE = '23514';
  END IF;

  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_legacy_cutover_batches_guard ON legacy_cutover_batches;
CREATE TRIGGER trg_legacy_cutover_batches_guard
  BEFORE UPDATE OR DELETE ON legacy_cutover_batches
  FOR EACH ROW EXECUTE FUNCTION guard_legacy_cutover_batch_mutation();

-- =============================================================================
-- 5. LEGACY CUTOVER ROWS (legacy_cutover_rows)
--    Row-level traceability, deterministic classification, source fingerprint,
--    and permanent duplicate-migration protection.
-- =============================================================================

CREATE TABLE IF NOT EXISTS legacy_cutover_rows (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id UUID NOT NULL REFERENCES legacy_cutover_batches(id) ON DELETE RESTRICT,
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
  source_reference TEXT,
  source_date DATE,
  source_amount NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (source_amount >= 0),
  student_id UUID REFERENCES students(id) ON DELETE RESTRICT,
  financial_account_id UUID REFERENCES financial_accounts(id) ON DELETE RESTRICT,
  target_debit_account_code TEXT,
  target_credit_account_code TEXT,
  target_journal_entry_id UUID REFERENCES journal_entries(id) ON DELETE RESTRICT,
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
  eligibility_status TEXT NOT NULL CHECK (
    eligibility_status IN ('eligible', 'opening_balance', 'excluded', 'manual_review')
  ),
  exclusion_reason TEXT,
  source_fingerprint CHAR(64) NOT NULL CHECK (source_fingerprint ~ '^[0-9a-f]{64}$'),
  source_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  processing_status TEXT NOT NULL DEFAULT 'pending' CHECK (
    processing_status IN ('pending', 'migrated', 'skipped', 'rolled_back', 'failed')
  ),
  error_details TEXT,
  processed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT legacy_cutover_rows_batch_source_unique UNIQUE (batch_id, source_record_type, source_record_id),
  CONSTRAINT legacy_cutover_rows_migrated_requires_eligible_and_je CHECK (
    processing_status <> 'migrated'
    OR (classification = 'eligible_row_level_bridge' AND target_journal_entry_id IS NOT NULL)
  )
);

-- Globally prevents migrating the same source record twice across separate cutover batches.
CREATE UNIQUE INDEX IF NOT EXISTS idx_legacy_cutover_rows_migrated_source_unique
  ON legacy_cutover_rows (source_record_type, source_record_id)
  WHERE processing_status = 'migrated';

-- Globally prevents migrating duplicate source fingerprints twice.
CREATE UNIQUE INDEX IF NOT EXISTS idx_legacy_cutover_rows_migrated_fingerprint_unique
  ON legacy_cutover_rows (source_fingerprint)
  WHERE processing_status = 'migrated';

CREATE INDEX IF NOT EXISTS idx_legacy_cutover_rows_batch_class
  ON legacy_cutover_rows (batch_id, classification, source_record_type);

CREATE INDEX IF NOT EXISTS idx_legacy_cutover_rows_fingerprint
  ON legacy_cutover_rows (source_fingerprint);

CREATE INDEX IF NOT EXISTS idx_legacy_cutover_rows_journal
  ON legacy_cutover_rows (target_journal_entry_id)
  WHERE target_journal_entry_id IS NOT NULL;

CREATE OR REPLACE FUNCTION guard_legacy_cutover_row_mutation()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'legacy_cutover_rows records are permanent audit history and cannot be deleted.'
      USING ERRCODE = '55000';
  END IF;

  IF NEW.batch_id IS DISTINCT FROM OLD.batch_id
     OR NEW.source_record_id IS DISTINCT FROM OLD.source_record_id
     OR NEW.source_record_type IS DISTINCT FROM OLD.source_record_type
     OR NEW.source_amount IS DISTINCT FROM OLD.source_amount
     OR NEW.classification IS DISTINCT FROM OLD.classification
     OR NEW.eligibility_status IS DISTINCT FROM OLD.eligibility_status
     OR NEW.source_fingerprint IS DISTINCT FROM OLD.source_fingerprint
     OR NEW.source_snapshot IS DISTINCT FROM OLD.source_snapshot
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Immutable source evidence and classification on legacy_cutover_rows cannot be modified.'
      USING ERRCODE = '55000';
  END IF;

  IF OLD.target_journal_entry_id IS NOT NULL
     AND NEW.target_journal_entry_id IS DISTINCT FROM OLD.target_journal_entry_id THEN
    RAISE EXCEPTION 'legacy_cutover_rows.target_journal_entry_id cannot be changed once linked.'
      USING ERRCODE = '55000';
  END IF;

  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_legacy_cutover_rows_guard ON legacy_cutover_rows;
CREATE TRIGGER trg_legacy_cutover_rows_guard
  BEFORE UPDATE OR DELETE ON legacy_cutover_rows
  FOR EACH ROW EXECUTE FUNCTION guard_legacy_cutover_row_mutation();

-- =============================================================================
-- 6. LEGACY OPENING BALANCES (legacy_opening_balances)
--    Documented, reconciled opening balances where row-level legacy history
--    cannot be reliably established. Posts into the existing GL ONLY.
-- =============================================================================

CREATE TABLE IF NOT EXISTS legacy_opening_balances (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reference_number TEXT NOT NULL UNIQUE CHECK (reference_number ~ '^OBC-[0-9]{4}-[0-9]{6,}$'),
  batch_id UUID NOT NULL REFERENCES legacy_cutover_batches(id) ON DELETE RESTRICT,
  ledger_account_id UUID NOT NULL REFERENCES ledger_accounts(id) ON DELETE RESTRICT,
  financial_account_id UUID REFERENCES financial_accounts(id) ON DELETE RESTRICT,
  balance_category TEXT NOT NULL CHECK (
    balance_category IN (
      'student_receivables',
      'unallocated_receipts',
      'student_credit_wallets',
      'refund_liabilities',
      'financial_account_cash_bank_mfs',
      'offset_opening_equity'
    )
  ),
  opening_amount NUMERIC(14, 2) NOT NULL CHECK (opening_amount > 0),
  direction TEXT NOT NULL CHECK (direction IN ('debit', 'credit')),
  cutover_date DATE NOT NULL,
  fiscal_period_id UUID NOT NULL REFERENCES fiscal_periods(id) ON DELETE RESTRICT,
  source_evidence TEXT NOT NULL CHECK (char_length(btrim(source_evidence)) >= 5),
  reconciliation_reference TEXT NOT NULL CHECK (char_length(btrim(reconciliation_reference)) >= 3),
  source_fingerprint CHAR(64) NOT NULL CHECK (source_fingerprint ~ '^[0-9a-f]{64}$'),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (
    status IN ('draft', 'pending_approval', 'approved', 'posted', 'rejected', 'cancelled')
  ),
  approval_request_id UUID UNIQUE REFERENCES finance_approval_requests(id) ON DELETE RESTRICT,
  journal_entry_id UUID REFERENCES journal_entries(id) ON DELETE RESTRICT,
  requested_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  posted_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  approved_at TIMESTAMPTZ,
  posted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT legacy_opening_balances_no_self_approval CHECK (
    approved_by IS NULL OR approved_by <> requested_by
  ),
  CONSTRAINT legacy_opening_balances_posted_requirements CHECK (
    status <> 'posted'
    OR (
      approval_request_id IS NOT NULL
      AND approved_by IS NOT NULL
      AND approved_at IS NOT NULL
      AND journal_entry_id IS NOT NULL
      AND posted_at IS NOT NULL
    )
  )
);

-- Prevent duplicate opening balance recognition for the same account, category, and cutover date.
CREATE UNIQUE INDEX IF NOT EXISTS idx_legacy_opening_balances_active_unique
  ON legacy_opening_balances (
    ledger_account_id,
    COALESCE(financial_account_id, '00000000-0000-0000-0000-000000000000'::uuid),
    balance_category,
    cutover_date
  )
  WHERE status IN ('pending_approval', 'approved', 'posted');

CREATE INDEX IF NOT EXISTS idx_legacy_opening_balances_batch
  ON legacy_opening_balances (batch_id, status);

CREATE INDEX IF NOT EXISTS idx_legacy_opening_balances_journal
  ON legacy_opening_balances (journal_entry_id)
  WHERE journal_entry_id IS NOT NULL;

CREATE OR REPLACE FUNCTION guard_legacy_opening_balance_mutation()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'legacy_opening_balances records are immutable audit history and cannot be deleted.'
      USING ERRCODE = '55000';
  END IF;

  IF OLD.status = 'posted' THEN
    RAISE EXCEPTION 'Posted opening balance record % is permanently immutable.', OLD.reference_number
      USING ERRCODE = '55000';
  END IF;

  IF OLD.status IN ('pending_approval', 'approved', 'rejected', 'cancelled') THEN
    IF NEW.ledger_account_id IS DISTINCT FROM OLD.ledger_account_id
       OR NEW.financial_account_id IS DISTINCT FROM OLD.financial_account_id
       OR NEW.balance_category IS DISTINCT FROM OLD.balance_category
       OR NEW.opening_amount IS DISTINCT FROM OLD.opening_amount
       OR NEW.direction IS DISTINCT FROM OLD.direction
       OR NEW.cutover_date IS DISTINCT FROM OLD.cutover_date
       OR NEW.fiscal_period_id IS DISTINCT FROM OLD.fiscal_period_id
       OR NEW.source_evidence IS DISTINCT FROM OLD.source_evidence
       OR NEW.reconciliation_reference IS DISTINCT FROM OLD.reconciliation_reference
       OR NEW.source_fingerprint IS DISTINCT FROM OLD.source_fingerprint
       OR NEW.requested_by IS DISTINCT FROM OLD.requested_by THEN
      RAISE EXCEPTION 'Submitted opening balance fields cannot be altered after submission.'
        USING ERRCODE = '55000';
    END IF;
  END IF;

  IF OLD.status IN ('rejected', 'cancelled') AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'Opening balance record in terminal status % cannot transition to %.', OLD.status, NEW.status
      USING ERRCODE = '55000';
  END IF;

  IF NEW.approved_by IS NOT NULL AND NEW.approved_by = OLD.requested_by THEN
    RAISE EXCEPTION 'Self-approval is forbidden on legacy_opening_balances.'
      USING ERRCODE = '23514';
  END IF;

  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_legacy_opening_balances_guard ON legacy_opening_balances;
CREATE TRIGGER trg_legacy_opening_balances_guard
  BEFORE UPDATE OR DELETE ON legacy_opening_balances
  FOR EACH ROW EXECUTE FUNCTION guard_legacy_opening_balance_mutation();
