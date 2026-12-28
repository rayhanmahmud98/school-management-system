-- Module 12 / Stage 6B: Finance Accounting Subsystem Foundation.
-- Forward-only migration: preserves migrations 001-013 and all legacy finance tables untouched.
--
-- Scope (Stage 6B ONLY):
--   - Granular accounting RBAC permissions & default role grants
--   - ledger_accounts (Chart of Accounts) + idempotent system account seed
--   - Optional nullable fee_categories.ledger_account_id mapping
--   - fiscal_periods (July 1 - June 30 monthly periods, advisory-lock overlap guard; no btree_gist)
--   - finance_approval_requests (unified maker/checker queue with DB-level self-approval guard)
--   - financial_accounts (cash/bank/MFS)
--   - journal_entries & journal_entry_lines (append-only double-entry GL with deferred balance trigger)
--   - financial_account_transactions (append-only signed sub-ledger; SUM(amount) = authoritative balance)
--   - v_financial_account_balances read-only view
--
-- Explicitly excluded from 014 (deferred to later stages):
--   - NO expense_category_id FK (expense_categories belongs to migration 016)
--   - NO import_batch_id FK (payment_import_batches belongs to migration 016)
--   - NO alterations to fee_payments, student_fee_invoices, fee_waivers, or finance_ledger_entries
--   - NO automatic posting or double-counting of legacy transactions into the new GL
--
-- IMPORTANT: Do NOT execute against production without a verified backup and staging dry run.

-- 1. Granular Stage 6B Finance Accounting permissions (additive to 008).
INSERT INTO permissions (code, module, display_name, description) VALUES
  ('finance.accounts.read', 'Finance', 'View financial accounts', 'Inspect institutional cash, bank, and MFS accounts and transaction statements.'),
  ('finance.accounts.manage', 'Finance', 'Manage financial accounts', 'Create, update, archive cash/bank/MFS accounts and record opening balances.'),
  ('finance.approvals.request', 'Finance', 'Submit finance approvals', 'Submit maker requests for sensitive finance operations requiring a second checker.'),
  ('finance.approvals.decide', 'Finance', 'Approve finance requests', 'Approve or reject maker/checker finance requests submitted by another user.'),
  ('finance.periods.manage', 'Finance', 'Manage fiscal periods', 'Generate, create, soft-close, and close monthly accounting fiscal periods.'),
  ('finance.periods.override', 'Finance', 'Post to soft-closed periods', 'Authorized override to post adjusting entries into soft-closed fiscal periods.'),
  ('finance.settings.manage', 'Finance', 'Manage accounting settings', 'Manage Chart of Accounts sub-accounts and accounting configuration.')
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (role_code, permission_code) VALUES
  ('admin', 'finance.accounts.read'),
  ('admin', 'finance.accounts.manage'),
  ('admin', 'finance.approvals.request'),
  ('admin', 'finance.approvals.decide'),
  ('admin', 'finance.periods.manage'),
  ('admin', 'finance.periods.override'),
  ('admin', 'finance.settings.manage'),
  ('principal', 'finance.accounts.read'),
  ('principal', 'finance.approvals.request'),
  ('principal', 'finance.approvals.decide'),
  ('accountant', 'finance.accounts.read'),
  ('accountant', 'finance.approvals.request')
ON CONFLICT (role_code, permission_code) DO NOTHING;

-- 2. Chart of Accounts (ledger_accounts).
CREATE TABLE IF NOT EXISTS ledger_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  account_type TEXT NOT NULL CHECK (
    account_type IN ('asset', 'liability', 'equity', 'revenue', 'expense')
  ),
  normal_balance TEXT NOT NULL CHECK (
    normal_balance IN ('debit', 'credit')
  ),
  parent_id UUID REFERENCES ledger_accounts(id) ON DELETE RESTRICT,
  is_system BOOLEAN NOT NULL DEFAULT FALSE,
  is_control_account BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  description TEXT,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT ledger_accounts_normal_balance_check CHECK (
    (account_type IN ('asset', 'expense') AND normal_balance = 'debit')
    OR (account_type IN ('liability', 'equity', 'revenue') AND normal_balance = 'credit')
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_ledger_accounts_code_lower
  ON ledger_accounts (LOWER(code));
CREATE INDEX IF NOT EXISTS idx_ledger_accounts_type_active
  ON ledger_accounts (account_type, is_active);
CREATE INDEX IF NOT EXISTS idx_ledger_accounts_parent
  ON ledger_accounts (parent_id)
  WHERE parent_id IS NOT NULL;

CREATE OR REPLACE FUNCTION guard_ledger_account_mutation()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.is_system THEN
      RAISE EXCEPTION 'System ledger account % cannot be deleted.', OLD.code
        USING ERRCODE = '55000';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.is_system THEN
    IF NEW.code IS DISTINCT FROM OLD.code
       OR NEW.account_type IS DISTINCT FROM OLD.account_type
       OR NEW.normal_balance IS DISTINCT FROM OLD.normal_balance
       OR NEW.is_system IS DISTINCT FROM OLD.is_system
       OR NEW.is_control_account IS DISTINCT FROM OLD.is_control_account THEN
      RAISE EXCEPTION 'Core identity fields of system ledger account % are immutable.', OLD.code
        USING ERRCODE = '55000';
    END IF;
  END IF;

  IF NEW.account_type IS DISTINCT FROM OLD.account_type
     OR NEW.normal_balance IS DISTINCT FROM OLD.normal_balance THEN
    RAISE EXCEPTION 'Ledger account type and normal balance cannot be changed after creation.'
      USING ERRCODE = '55000';
  END IF;

  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_ledger_accounts_guard ON ledger_accounts;
CREATE TRIGGER trg_ledger_accounts_guard
  BEFORE UPDATE OR DELETE ON ledger_accounts
  FOR EACH ROW EXECUTE FUNCTION guard_ledger_account_mutation();

-- Seed top-level system accounts idempotently.
INSERT INTO ledger_accounts (code, name, account_type, normal_balance, is_system, is_control_account, description)
SELECT v.code, v.name, v.account_type, v.normal_balance, TRUE, v.is_control_account, v.description
FROM (VALUES
  ('1000', 'Cash on Hand', 'asset', 'debit', TRUE, 'Control account for institutional cash boxes.'),
  ('1010', 'Bank Accounts', 'asset', 'debit', TRUE, 'Control account for institutional bank accounts.'),
  ('1020', 'Mobile Financial Services', 'asset', 'debit', TRUE, 'Control account for institutional MFS accounts (bKash, Nagad, Rocket, etc.).'),
  ('1100', 'Student Accounts Receivable', 'asset', 'debit', TRUE, 'Control account for outstanding student fee receivables.'),
  ('2100', 'Unallocated Student Receipts', 'liability', 'credit', TRUE, 'Control account for received student funds pending invoice allocation.'),
  ('2200', 'Student Credit Wallet Liability', 'liability', 'credit', TRUE, 'Control account for advance student credit wallet balances.'),
  ('2300', 'Refunds Payable', 'liability', 'credit', TRUE, 'Control account for approved student refunds pending payout.'),
  ('3000', 'Institutional Opening Equity', 'equity', 'credit', FALSE, 'Opening balance equity and institutional retained fund.'),
  ('4000', 'Fee Revenue', 'revenue', 'credit', FALSE, 'Parent and fallback revenue account for student fee billing.'),
  ('5000', 'Operating Expenses', 'expense', 'debit', FALSE, 'Parent account for institutional operating expenses.'),
  ('5800', 'Reconciliation Variance', 'expense', 'debit', FALSE, 'Cash over/short and approved reconciliation adjustments.'),
  ('5900', 'Fee Waivers & Scholarships', 'expense', 'debit', FALSE, 'Scholarships, sibling discounts, hardship waivers, and concessions.')
) AS v(code, name, account_type, normal_balance, is_control_account, description)
WHERE NOT EXISTS (
  SELECT 1 FROM ledger_accounts existing WHERE LOWER(existing.code) = LOWER(v.code)
);

-- Seed standard revenue sub-accounts referencing 4000 (including approved 4040 Transport & 4050 Library Fines).
INSERT INTO ledger_accounts (code, name, account_type, normal_balance, parent_id, is_system, is_control_account, description)
SELECT v.code, v.name, 'revenue', 'credit', p.id, TRUE, FALSE, v.description
FROM (VALUES
  ('4010', 'Tuition Fee Revenue', 'Recurring student tuition fee revenue.'),
  ('4020', 'Admission & Registration Revenue', 'Student admission, re-admission, and registration fee revenue.'),
  ('4030', 'Examination Fee Revenue', 'Examination, assessment, and mark-sheet fee revenue.'),
  ('4040', 'Transport Revenue', 'Approved future transport billing revenue (no automatic invoicing in Stage 6B).'),
  ('4050', 'Library Fines Revenue', 'Approved library overdue and damage fine revenue.')
) AS v(code, name, description)
CROSS JOIN (
  SELECT id FROM ledger_accounts WHERE LOWER(code) = '4000' LIMIT 1
) p
WHERE NOT EXISTS (
  SELECT 1 FROM ledger_accounts existing WHERE LOWER(existing.code) = LOWER(v.code)
);

-- 3. Optional nullable fee_categories.ledger_account_id mapping (additive column on existing table).
ALTER TABLE fee_categories
  ADD COLUMN IF NOT EXISTS ledger_account_id UUID REFERENCES ledger_accounts(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_fee_categories_ledger_account
  ON fee_categories (ledger_account_id)
  WHERE ledger_account_id IS NOT NULL;

-- 4. Fiscal Periods (1 July - 30 June, monthly periods, independent of academic_years, Asia/Dhaka default).
CREATE TABLE IF NOT EXISTS fiscal_periods (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  fiscal_year_label TEXT NOT NULL,
  fiscal_year_start_year SMALLINT NOT NULL CHECK (fiscal_year_start_year BETWEEN 1970 AND 2200),
  period_number SMALLINT NOT NULL CHECK (period_number BETWEEN 1 AND 12),
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'Asia/Dhaka',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'soft_closed', 'closed')),
  closed_at TIMESTAMPTZ,
  closed_by UUID REFERENCES users(id) ON DELETE SET NULL,
  reopened_at TIMESTAMPTZ,
  reopened_by UUID REFERENCES users(id) ON DELETE SET NULL,
  reopen_reason TEXT,
  notes TEXT,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fiscal_periods_date_order CHECK (end_date >= start_date)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_fiscal_periods_code_lower
  ON fiscal_periods (LOWER(code));
CREATE UNIQUE INDEX IF NOT EXISTS idx_fiscal_periods_fy_number
  ON fiscal_periods (fiscal_year_start_year, period_number);
CREATE INDEX IF NOT EXISTS idx_fiscal_periods_dates
  ON fiscal_periods (start_date, end_date);
CREATE INDEX IF NOT EXISTS idx_fiscal_periods_status
  ON fiscal_periods (status);

-- Concurrency-safe non-overlapping date range enforcement without requiring btree_gist extension.
CREATE OR REPLACE FUNCTION guard_fiscal_period_integrity()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'fiscal_periods records cannot be deleted; close periods instead.'
      USING ERRCODE = '55000';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('school_monitor_fiscal_periods'));

  IF EXISTS (
    SELECT 1 FROM fiscal_periods fp
    WHERE fp.id <> NEW.id
      AND fp.start_date <= NEW.end_date
      AND fp.end_date >= NEW.start_date
  ) THEN
    RAISE EXCEPTION 'Fiscal period dates (% to %) overlap an existing fiscal period.', NEW.start_date, NEW.end_date
      USING ERRCODE = '23P01';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.code IS DISTINCT FROM OLD.code
       OR NEW.start_date IS DISTINCT FROM OLD.start_date
       OR NEW.end_date IS DISTINCT FROM OLD.end_date
       OR NEW.fiscal_year_start_year IS DISTINCT FROM OLD.fiscal_year_start_year
       OR NEW.period_number IS DISTINCT FROM OLD.period_number THEN
      RAISE EXCEPTION 'Fiscal period code and date boundaries cannot be modified after creation.'
        USING ERRCODE = '55000';
    END IF;

    IF OLD.status = 'closed' AND NEW.status <> 'closed' THEN
      IF NEW.reopen_reason IS NULL OR char_length(btrim(NEW.reopen_reason)) < 3 THEN
        RAISE EXCEPTION 'Reopening a closed fiscal period requires a documented reason.'
          USING ERRCODE = '23514';
      END IF;
    END IF;

    NEW.updated_at := NOW();
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_fiscal_periods_guard ON fiscal_periods;
CREATE TRIGGER trg_fiscal_periods_guard
  BEFORE INSERT OR UPDATE OR DELETE ON fiscal_periods
  FOR EACH ROW EXECUTE FUNCTION guard_fiscal_period_integrity();

-- 5. Unified Maker/Checker Approval Requests (finance_approval_requests).
CREATE TABLE IF NOT EXISTS finance_approval_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_number TEXT NOT NULL UNIQUE,
  request_type TEXT NOT NULL CHECK (
    request_type IN (
      'refund',
      'payment_reversal',
      'allocation_reversal',
      'wallet_adjustment',
      'account_transfer',
      'expense_payment',
      'reconciliation_adjustment',
      'waiver',
      'journal_reversal',
      'fiscal_period_reopen'
    )
  ),
  target_type TEXT NOT NULL,
  target_id UUID,
  amount NUMERIC(14, 2) CHECK (amount IS NULL OR amount >= 0),
  reason TEXT NOT NULL CHECK (char_length(btrim(reason)) >= 3),
  payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  payload_hash TEXT NOT NULL CHECK (char_length(payload_hash) = 64),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'approved', 'rejected', 'cancelled', 'executed')
  ),
  requested_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  decided_at TIMESTAMPTZ,
  decision_reason TEXT,
  required_permission TEXT NOT NULL DEFAULT 'finance.approvals.decide',
  supersedes_request_id UUID REFERENCES finance_approval_requests(id) ON DELETE RESTRICT,
  executed_at TIMESTAMPTZ,
  executed_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  execution_result_json JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT approval_no_self_decision CHECK (decided_by IS NULL OR decided_by <> requested_by),
  CONSTRAINT approval_decided_by_required CHECK (status NOT IN ('approved', 'rejected') OR decided_by IS NOT NULL),
  CONSTRAINT approval_decided_at_required CHECK (status NOT IN ('approved', 'rejected') OR decided_at IS NOT NULL),
  CONSTRAINT approval_reject_reason_required CHECK (
    status <> 'rejected' OR (decision_reason IS NOT NULL AND char_length(btrim(decision_reason)) >= 3)
  )
);

CREATE INDEX IF NOT EXISTS idx_finance_approvals_status_created
  ON finance_approval_requests (status, requested_at DESC);
CREATE INDEX IF NOT EXISTS idx_finance_approvals_type_target
  ON finance_approval_requests (request_type, target_id);
CREATE INDEX IF NOT EXISTS idx_finance_approvals_requested_by
  ON finance_approval_requests (requested_by, requested_at DESC);

CREATE OR REPLACE FUNCTION guard_finance_approval_request_mutation()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'finance_approval_requests records are immutable history and cannot be deleted.'
      USING ERRCODE = '55000';
  END IF;

  -- Immutable submitted business data after request creation.
  IF NEW.request_number IS DISTINCT FROM OLD.request_number
     OR NEW.request_type IS DISTINCT FROM OLD.request_type
     OR NEW.target_type IS DISTINCT FROM OLD.target_type
     OR NEW.target_id IS DISTINCT FROM OLD.target_id
     OR NEW.amount IS DISTINCT FROM OLD.amount
     OR NEW.reason IS DISTINCT FROM OLD.reason
     OR NEW.payload_json IS DISTINCT FROM OLD.payload_json
     OR NEW.payload_hash IS DISTINCT FROM OLD.payload_hash
     OR NEW.requested_by IS DISTINCT FROM OLD.requested_by
     OR NEW.requested_at IS DISTINCT FROM OLD.requested_at
     OR NEW.required_permission IS DISTINCT FROM OLD.required_permission
     OR NEW.supersedes_request_id IS DISTINCT FROM OLD.supersedes_request_id THEN
    RAISE EXCEPTION 'Submitted approval request data cannot be modified after creation.'
      USING ERRCODE = '55000';
  END IF;

  IF OLD.status IN ('rejected', 'cancelled', 'executed') THEN
    RAISE EXCEPTION 'Approval request in terminal status % cannot be modified.', OLD.status
      USING ERRCODE = '55000';
  END IF;

  IF OLD.status = 'pending' THEN
    IF NEW.status NOT IN ('pending', 'approved', 'rejected', 'cancelled') THEN
      RAISE EXCEPTION 'Invalid approval status transition from pending to %.', NEW.status
        USING ERRCODE = '23514';
    END IF;
    IF NEW.status IN ('approved', 'rejected') THEN
      IF NEW.decided_by IS NULL OR NEW.decided_by = OLD.requested_by THEN
        RAISE EXCEPTION 'Self-approval or missing checker is forbidden on finance approval requests.'
          USING ERRCODE = '23514';
      END IF;
    END IF;
  ELSIF OLD.status = 'approved' THEN
    IF NEW.status <> 'executed'
       OR NEW.decided_by IS DISTINCT FROM OLD.decided_by
       OR NEW.decided_at IS DISTINCT FROM OLD.decided_at
       OR NEW.decision_reason IS DISTINCT FROM OLD.decision_reason THEN
      RAISE EXCEPTION 'Approved requests may only transition once to executed without altering the decision.'
        USING ERRCODE = '55000';
    END IF;
  END IF;

  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_finance_approvals_guard ON finance_approval_requests;
CREATE TRIGGER trg_finance_approvals_guard
  BEFORE UPDATE OR DELETE ON finance_approval_requests
  FOR EACH ROW EXECUTE FUNCTION guard_finance_approval_request_mutation();

-- 6. Financial Accounts (Cash, Bank, MFS) referencing ledger_accounts.
-- NOTE: opening_balance is historical metadata ONLY. Authoritative balance is always SUM(financial_account_transactions.amount).
CREATE TABLE IF NOT EXISTS financial_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  account_type TEXT NOT NULL CHECK (account_type IN ('cash', 'bank', 'mfs')),
  ledger_account_id UUID NOT NULL UNIQUE REFERENCES ledger_accounts(id) ON DELETE RESTRICT,
  provider_name TEXT,
  account_number_masked TEXT,
  branch_name TEXT,
  opening_balance NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (opening_balance >= 0),
  opening_balance_date DATE NOT NULL,
  allow_negative_balance BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'archived')),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_financial_accounts_code_lower
  ON financial_accounts (LOWER(code));
CREATE INDEX IF NOT EXISTS idx_financial_accounts_type_status
  ON financial_accounts (account_type, status);

CREATE OR REPLACE FUNCTION guard_financial_account_mutation()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'financial_accounts records cannot be deleted; archive accounts instead.'
      USING ERRCODE = '55000';
  END IF;

  IF NEW.code IS DISTINCT FROM OLD.code
     OR NEW.account_type IS DISTINCT FROM OLD.account_type
     OR NEW.ledger_account_id IS DISTINCT FROM OLD.ledger_account_id
     OR NEW.opening_balance IS DISTINCT FROM OLD.opening_balance
     OR NEW.opening_balance_date IS DISTINCT FROM OLD.opening_balance_date THEN
    RAISE EXCEPTION 'Account code, type, ledger mapping, and historical opening balance are immutable.'
      USING ERRCODE = '55000';
  END IF;

  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_financial_accounts_guard ON financial_accounts;
CREATE TRIGGER trg_financial_accounts_guard
  BEFORE UPDATE OR DELETE ON financial_accounts
  FOR EACH ROW EXECUTE FUNCTION guard_financial_account_mutation();

-- 7. Double-Entry General Ledger Headers (journal_entries).
CREATE TABLE IF NOT EXISTS journal_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  entry_number TEXT NOT NULL UNIQUE,
  entry_date DATE NOT NULL,
  fiscal_period_id UUID NOT NULL REFERENCES fiscal_periods(id) ON DELETE RESTRICT,
  source_type TEXT NOT NULL CHECK (
    source_type IN (
      'opening_balance',
      'manual_adjustment',
      'manual_reversal',
      'invoice',
      'waiver',
      'invoice_cancel',
      'payment',
      'allocation',
      'wallet_credit',
      'wallet_apply',
      'wallet_adjust',
      'refund',
      'transfer',
      'expense',
      'reconciliation_adj',
      'legacy_bridge'
    )
  ),
  source_id UUID NOT NULL,
  description TEXT NOT NULL CHECK (char_length(btrim(description)) >= 3),
  status TEXT NOT NULL DEFAULT 'posted' CHECK (status = 'posted'),
  reversal_of_entry_id UUID REFERENCES journal_entries(id) ON DELETE RESTRICT,
  approval_request_id UUID REFERENCES finance_approval_requests(id) ON DELETE RESTRICT,
  idempotency_key TEXT UNIQUE,
  created_txid BIGINT NOT NULL DEFAULT txid_current(),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  approved_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT journal_no_self_reversal CHECK (reversal_of_entry_id IS NULL OR reversal_of_entry_id <> id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_journal_entries_single_reversal
  ON journal_entries (reversal_of_entry_id)
  WHERE reversal_of_entry_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_journal_entries_date
  ON journal_entries (entry_date DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_journal_entries_source
  ON journal_entries (source_type, source_id);
CREATE INDEX IF NOT EXISTS idx_journal_entries_period
  ON journal_entries (fiscal_period_id, entry_date DESC);

CREATE OR REPLACE FUNCTION guard_journal_entry_insert()
RETURNS TRIGGER AS $$
DECLARE
  v_period RECORD;
BEGIN
  SELECT id, start_date, end_date, status, code
  INTO v_period
  FROM fiscal_periods
  WHERE id = NEW.fiscal_period_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Fiscal period % does not exist.', NEW.fiscal_period_id
      USING ERRCODE = '23503';
  END IF;

  IF NEW.entry_date < v_period.start_date OR NEW.entry_date > v_period.end_date THEN
    RAISE EXCEPTION 'Journal entry date % falls outside fiscal period % (% to %).',
      NEW.entry_date, v_period.code, v_period.start_date, v_period.end_date
      USING ERRCODE = '23514';
  END IF;

  IF v_period.status = 'closed' THEN
    RAISE EXCEPTION 'Cannot post journal entry into closed fiscal period %.', v_period.code
      USING ERRCODE = '55000';
  END IF;

  IF v_period.status = 'soft_closed'
     AND current_setting('school_monitor.allow_soft_closed_posting', true) IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'Posting into soft-closed fiscal period % requires explicit override authorization.', v_period.code
      USING ERRCODE = '55000';
  END IF;

  NEW.created_txid := txid_current();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION prevent_append_only_gl_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION '% is append-only; % operations are forbidden. Post a reversing journal entry instead.', TG_TABLE_NAME, TG_OP
    USING ERRCODE = '55000';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_journal_entries_insert_guard ON journal_entries;
CREATE TRIGGER trg_journal_entries_insert_guard
  BEFORE INSERT ON journal_entries
  FOR EACH ROW EXECUTE FUNCTION guard_journal_entry_insert();

DROP TRIGGER IF EXISTS trg_journal_entries_immutable ON journal_entries;
CREATE TRIGGER trg_journal_entries_immutable
  BEFORE UPDATE OR DELETE ON journal_entries
  FOR EACH ROW EXECUTE FUNCTION prevent_append_only_gl_mutation();

-- 8. Double-Entry General Ledger Lines (journal_entry_lines).
-- NOTE: expense_category_id is intentionally omitted in 014; add in migration 016 after expense_categories exists.
CREATE TABLE IF NOT EXISTS journal_entry_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  journal_entry_id UUID NOT NULL REFERENCES journal_entries(id) ON DELETE RESTRICT,
  line_number SMALLINT NOT NULL CHECK (line_number > 0),
  ledger_account_id UUID NOT NULL REFERENCES ledger_accounts(id) ON DELETE RESTRICT,
  debit_amount NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (debit_amount >= 0),
  credit_amount NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (credit_amount >= 0),
  student_id UUID REFERENCES students(id) ON DELETE RESTRICT,
  financial_account_id UUID REFERENCES financial_accounts(id) ON DELETE RESTRICT,
  fee_category_id UUID REFERENCES fee_categories(id) ON DELETE RESTRICT,
  memo TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT journal_line_single_sided_positive CHECK (
    (debit_amount > 0 AND credit_amount = 0)
    OR (credit_amount > 0 AND debit_amount = 0)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_journal_lines_entry_number
  ON journal_entry_lines (journal_entry_id, line_number);
CREATE INDEX IF NOT EXISTS idx_journal_lines_account
  ON journal_entry_lines (ledger_account_id, journal_entry_id);
CREATE INDEX IF NOT EXISTS idx_journal_lines_student
  ON journal_entry_lines (student_id)
  WHERE student_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_journal_lines_fin_account
  ON journal_entry_lines (financial_account_id)
  WHERE financial_account_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_journal_lines_fee_category
  ON journal_entry_lines (fee_category_id)
  WHERE fee_category_id IS NOT NULL;

CREATE OR REPLACE FUNCTION guard_journal_line_insert()
RETURNS TRIGGER AS $$
DECLARE
  v_account RECORD;
  v_entry_txid BIGINT;
BEGIN
  SELECT created_txid INTO v_entry_txid
  FROM journal_entries
  WHERE id = NEW.journal_entry_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Journal entry % does not exist.', NEW.journal_entry_id
      USING ERRCODE = '23503';
  END IF;

  -- Prevent later transactions from appending extra lines to an already-committed journal header.
  IF v_entry_txid <> txid_current() THEN
    RAISE EXCEPTION 'Cannot append lines to an already-committed journal entry %.', NEW.journal_entry_id
      USING ERRCODE = '55000';
  END IF;

  SELECT id, code, is_active, is_control_account
  INTO v_account
  FROM ledger_accounts
  WHERE id = NEW.ledger_account_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ledger account % does not exist.', NEW.ledger_account_id
      USING ERRCODE = '23503';
  END IF;

  IF NOT v_account.is_active THEN
    RAISE EXCEPTION 'Ledger account % is inactive and cannot receive new postings.', v_account.code
      USING ERRCODE = '55000';
  END IF;

  IF v_account.is_control_account
     AND current_setting('school_monitor.allow_control_account_posting', true) IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'Direct manual posting to control account % is forbidden.', v_account.code
      USING ERRCODE = '55000';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_journal_lines_insert_guard ON journal_entry_lines;
CREATE TRIGGER trg_journal_lines_insert_guard
  BEFORE INSERT ON journal_entry_lines
  FOR EACH ROW EXECUTE FUNCTION guard_journal_line_insert();

DROP TRIGGER IF EXISTS trg_journal_lines_immutable ON journal_entry_lines;
CREATE TRIGGER trg_journal_lines_immutable
  BEFORE UPDATE OR DELETE ON journal_entry_lines
  FOR EACH ROW EXECUTE FUNCTION prevent_append_only_gl_mutation();

-- Commit-time deferred constraint trigger guaranteeing every journal entry has >= 2 lines and exact debit = credit.
CREATE OR REPLACE FUNCTION validate_journal_entry_balance()
RETURNS TRIGGER AS $$
DECLARE
  v_entry_id UUID;
  v_line_count INTEGER;
  v_total_debit NUMERIC(14, 2);
  v_total_credit NUMERIC(14, 2);
BEGIN
  IF TG_TABLE_NAME = 'journal_entries' THEN
    v_entry_id := NEW.id;
  ELSE
    v_entry_id := NEW.journal_entry_id;
  END IF;

  SELECT
    COUNT(*)::int,
    COALESCE(SUM(debit_amount), 0)::NUMERIC(14, 2),
    COALESCE(SUM(credit_amount), 0)::NUMERIC(14, 2)
  INTO v_line_count, v_total_debit, v_total_credit
  FROM journal_entry_lines
  WHERE journal_entry_id = v_entry_id;

  IF v_line_count < 2 THEN
    RAISE EXCEPTION 'Journal entry % must have at least 2 lines (found %).', v_entry_id, v_line_count
      USING ERRCODE = '23514';
  END IF;

  IF v_total_debit <= 0 OR v_total_debit <> v_total_credit THEN
    RAISE EXCEPTION 'Journal entry % is unbalanced (debit=%, credit=%).', v_entry_id, v_total_debit, v_total_credit
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_journal_entry_balance_header ON journal_entries;
CREATE CONSTRAINT TRIGGER trg_journal_entry_balance_header
  AFTER INSERT ON journal_entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION validate_journal_entry_balance();

DROP TRIGGER IF EXISTS trg_journal_entry_balance_lines ON journal_entry_lines;
CREATE CONSTRAINT TRIGGER trg_journal_entry_balance_lines
  AFTER INSERT ON journal_entry_lines
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION validate_journal_entry_balance();

-- 9. Financial Account Transaction Sub-Ledger (append-only, signed amounts).
-- Authoritative account balance invariant: SUM(amount). NEVER add financial_accounts.opening_balance again.
CREATE TABLE IF NOT EXISTS financial_account_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  financial_account_id UUID NOT NULL REFERENCES financial_accounts(id) ON DELETE RESTRICT,
  journal_entry_id UUID NOT NULL REFERENCES journal_entries(id) ON DELETE RESTRICT,
  transaction_date DATE NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('inflow', 'outflow')),
  amount NUMERIC(14, 2) NOT NULL,
  source_type TEXT NOT NULL CHECK (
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
      'reconciliation_adj'
    )
  ),
  source_id UUID NOT NULL,
  external_reference TEXT,
  description TEXT NOT NULL,
  recorded_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fin_acct_tx_signed_amount CHECK (
    (direction = 'inflow' AND amount > 0)
    OR (direction = 'outflow' AND amount < 0)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_fin_acct_tx_source_unique
  ON financial_account_transactions (financial_account_id, source_type, source_id);
CREATE INDEX IF NOT EXISTS idx_fin_acct_tx_account_date
  ON financial_account_transactions (financial_account_id, transaction_date DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_fin_acct_tx_journal
  ON financial_account_transactions (journal_entry_id);

DROP TRIGGER IF EXISTS trg_fin_acct_tx_immutable ON financial_account_transactions;
CREATE TRIGGER trg_fin_acct_tx_immutable
  BEFORE UPDATE OR DELETE ON financial_account_transactions
  FOR EACH ROW EXECUTE FUNCTION prevent_append_only_gl_mutation();

-- 10. Read-only view enforcing the single authoritative balance convention.
CREATE OR REPLACE VIEW v_financial_account_balances AS
SELECT
  fa.id AS financial_account_id,
  fa.code,
  fa.name,
  fa.account_type,
  fa.status,
  COALESCE(SUM(t.amount), 0)::NUMERIC(14, 2) AS current_balance
FROM financial_accounts fa
LEFT JOIN financial_account_transactions t
  ON t.financial_account_id = fa.id
GROUP BY fa.id, fa.code, fa.name, fa.account_type, fa.status;
