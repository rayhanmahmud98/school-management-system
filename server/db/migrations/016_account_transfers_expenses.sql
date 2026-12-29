-- Module 12 / Stage 6D: Account Transfers, Expense Categories, Expense Vouchers & Attachments.
-- Forward-only migration: preserves migrations 001-015 and all historical financial records untouched.
--
-- Reuses existing Stage 6B (014) foundations without duplicating them:
--   - financial_accounts (including allow_negative_balance)
--   - financial_account_transactions (transfer_out, transfer_in, transfer_reversal, expense_payment, expense_reversal)
--   - journal_entries (source_type 'transfer', 'expense', 'manual_reversal')
--   - journal_entry_lines (adds deferred nullable expense_category_id FK)
--   - finance_approval_requests (already supports 'account_transfer' and 'expense_payment')
--   - prevent_append_only_gl_mutation() trigger function
--
-- Explicitly excluded from 016:
--   - NO destructive SQL (DROP TABLE / DROP COLUMN / DELETE FROM / TRUNCATE)
--   - NO recreation of foundation tables or duplicate enum values
--   - NO fabricated historical financial transactions or ledger accounts
--   - NO mutable balance columns on account_transfers or financial_accounts
--
-- IMPORTANT: Do NOT execute against production without a verified backup and staging dry run.

-- =============================================================================
-- 1. GRANULAR STAGE 6D RBAC PERMISSIONS & DEFAULT ROLE GRANTS (Additive)
-- =============================================================================

INSERT INTO permissions (code, module, display_name, description) VALUES
  ('finance.transfers.read', 'Finance', 'View account transfers', 'View institutional cash, bank, and MFS account transfers and details.'),
  ('finance.transfers.create', 'Finance', 'Create account transfers', 'Submit maker requests to transfer funds between active financial accounts.'),
  ('finance.transfers.approve', 'Finance', 'Approve account transfers', 'Approve or reject pending account transfer requests submitted by another user.'),
  ('finance.transfers.execute', 'Finance', 'Execute account transfers', 'Execute approved account transfers and post corresponding ledger entries.'),
  ('finance.transfers.reverse', 'Finance', 'Reverse account transfers', 'Submit or approve reversals of executed account transfers.'),
  ('finance.expenses.categories.manage', 'Finance', 'Manage expense categories', 'Create, edit, activate, and deactivate expense categories mapped to expense ledger accounts.'),
  ('finance.expenses.read', 'Finance', 'View expense vouchers', 'Inspect institutional expense categories, vouchers, and payment details.'),
  ('finance.expenses.create', 'Finance', 'Create expense vouchers', 'Create, edit, cancel, and submit draft expense vouchers for approval.'),
  ('finance.expenses.approve', 'Finance', 'Approve expense vouchers', 'Approve or reject submitted expense vouchers requested by another user.'),
  ('finance.expenses.pay', 'Finance', 'Pay expense vouchers', 'Execute payout for approved expense vouchers and post GL entries.'),
  ('finance.expenses.reverse', 'Finance', 'Reverse expense vouchers', 'Submit or approve reversals of paid expense vouchers.'),
  ('finance.expenses.attachments.read', 'Finance', 'View expense attachments', 'Download and inspect supporting bills and receipts attached to expense vouchers.'),
  ('finance.expenses.attachments.manage', 'Finance', 'Manage expense attachments', 'Upload and archive supporting documents on draft expense vouchers.'),
  ('finance.expenses.reports.read', 'Finance', 'View expense reports', 'View and export institutional expense and transfer summaries.')
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (role_code, permission_code) VALUES
  ('admin', 'finance.transfers.read'),
  ('admin', 'finance.transfers.create'),
  ('admin', 'finance.transfers.approve'),
  ('admin', 'finance.transfers.execute'),
  ('admin', 'finance.transfers.reverse'),
  ('admin', 'finance.expenses.categories.manage'),
  ('admin', 'finance.expenses.read'),
  ('admin', 'finance.expenses.create'),
  ('admin', 'finance.expenses.approve'),
  ('admin', 'finance.expenses.pay'),
  ('admin', 'finance.expenses.reverse'),
  ('admin', 'finance.expenses.attachments.read'),
  ('admin', 'finance.expenses.attachments.manage'),
  ('admin', 'finance.expenses.reports.read'),
  ('principal', 'finance.transfers.read'),
  ('principal', 'finance.transfers.approve'),
  ('principal', 'finance.transfers.reverse'),
  ('principal', 'finance.expenses.read'),
  ('principal', 'finance.expenses.approve'),
  ('principal', 'finance.expenses.reverse'),
  ('principal', 'finance.expenses.attachments.read'),
  ('principal', 'finance.expenses.reports.read'),
  ('accountant', 'finance.transfers.read'),
  ('accountant', 'finance.transfers.create'),
  ('accountant', 'finance.transfers.execute'),
  ('accountant', 'finance.expenses.categories.manage'),
  ('accountant', 'finance.expenses.read'),
  ('accountant', 'finance.expenses.create'),
  ('accountant', 'finance.expenses.pay'),
  ('accountant', 'finance.expenses.attachments.read'),
  ('accountant', 'finance.expenses.attachments.manage'),
  ('accountant', 'finance.expenses.reports.read')
ON CONFLICT (role_code, permission_code) DO NOTHING;

-- =============================================================================
-- 2. EXTEND finance_approval_requests.request_type FOR REVERSALS ONLY
--    (Preserves existing 'account_transfer' and 'expense_payment' from 014.)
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
        'waiver',
        'journal_reversal',
        'fiscal_period_reopen'
      )
    );
END $$;

-- =============================================================================
-- 3. EXPENSE CATEGORIES (expense_categories)
--    Maps institutional expense categories to eligible non-control expense GL accounts.
-- =============================================================================

CREATE TABLE IF NOT EXISTS expense_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  ledger_account_id UUID NOT NULL REFERENCES ledger_accounts(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_expense_categories_code_lower
  ON expense_categories (LOWER(code));
CREATE UNIQUE INDEX IF NOT EXISTS idx_expense_categories_name_lower
  ON expense_categories (LOWER(name));
CREATE INDEX IF NOT EXISTS idx_expense_categories_status
  ON expense_categories (status);
CREATE INDEX IF NOT EXISTS idx_expense_categories_ledger_account
  ON expense_categories (ledger_account_id);

CREATE OR REPLACE FUNCTION guard_expense_category_integrity()
RETURNS TRIGGER AS $$
DECLARE
  v_acc RECORD;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'expense_categories records cannot be deleted; deactivate categories instead.'
      USING ERRCODE = '55000';
  END IF;

  IF TG_OP = 'INSERT'
     OR NEW.ledger_account_id IS DISTINCT FROM OLD.ledger_account_id
     OR (OLD.status = 'inactive' AND NEW.status = 'active') THEN
    SELECT id, code, account_type, is_control_account, is_active
    INTO v_acc
    FROM ledger_accounts
    WHERE id = NEW.ledger_account_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Referenced ledger account % does not exist.', NEW.ledger_account_id
        USING ERRCODE = '23503';
    END IF;

    IF v_acc.account_type <> 'expense' THEN
      RAISE EXCEPTION 'Expense category ledger mapping (%) must be an expense account (found %).',
        v_acc.code, v_acc.account_type
        USING ERRCODE = '23514';
    END IF;

    IF v_acc.is_control_account THEN
      RAISE EXCEPTION 'Expense category ledger mapping (%) cannot target a control account.',
        v_acc.code
        USING ERRCODE = '23514';
    END IF;

    IF NOT v_acc.is_active THEN
      RAISE EXCEPTION 'Expense category ledger mapping (%) must reference an active ledger account.',
        v_acc.code
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.code IS DISTINCT FROM OLD.code THEN
      RAISE EXCEPTION 'Expense category code cannot be modified after creation.'
        USING ERRCODE = '55000';
    END IF;
    NEW.updated_at := NOW();
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_expense_categories_guard ON expense_categories;
CREATE TRIGGER trg_expense_categories_guard
  BEFORE INSERT OR UPDATE OR DELETE ON expense_categories
  FOR EACH ROW EXECUTE FUNCTION guard_expense_category_integrity();

-- =============================================================================
-- 4. DEFERRED LINK ON journal_entry_lines (from migration 014 line 522)
--    Additive nullable FK; existing posted journal lines remain untouched (NULL).
-- =============================================================================

ALTER TABLE journal_entry_lines
  ADD COLUMN IF NOT EXISTS expense_category_id UUID REFERENCES expense_categories(id) ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS idx_journal_lines_expense_category
  ON journal_entry_lines (expense_category_id)
  WHERE expense_category_id IS NOT NULL;

-- =============================================================================
-- 5. ACCOUNT TRANSFERS (account_transfers)
--    Tracks maker/checker transfers between active cash, bank, and MFS accounts.
--    No mutable balance column; balances remain derived from financial_account_transactions.
-- =============================================================================

CREATE TABLE IF NOT EXISTS account_transfers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  transfer_number TEXT NOT NULL UNIQUE,
  source_account_id UUID NOT NULL REFERENCES financial_accounts(id) ON DELETE RESTRICT,
  destination_account_id UUID NOT NULL REFERENCES financial_accounts(id) ON DELETE RESTRICT,
  amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
  transfer_date DATE NOT NULL,
  reference_number TEXT,
  reason TEXT NOT NULL CHECK (char_length(btrim(reason)) >= 3),
  status TEXT NOT NULL DEFAULT 'pending_approval' CHECK (
    status IN ('pending_approval', 'executed', 'rejected', 'cancelled', 'reversed')
  ),
  approval_request_id UUID NOT NULL UNIQUE REFERENCES finance_approval_requests(id) ON DELETE RESTRICT,
  journal_entry_id UUID REFERENCES journal_entries(id) ON DELETE RESTRICT,
  reversal_approval_request_id UUID UNIQUE REFERENCES finance_approval_requests(id) ON DELETE RESTRICT,
  reversal_journal_entry_id UUID REFERENCES journal_entries(id) ON DELETE RESTRICT,
  reversal_reason TEXT,
  requested_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  executed_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  reversed_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  idempotency_key TEXT,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  approved_at TIMESTAMPTZ,
  executed_at TIMESTAMPTZ,
  reversed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT account_transfers_distinct_accounts CHECK (source_account_id <> destination_account_id),
  CONSTRAINT account_transfers_no_self_approval CHECK (approved_by IS NULL OR approved_by <> requested_by),
  CONSTRAINT account_transfers_executed_metadata CHECK (
    status NOT IN ('executed', 'reversed')
    OR (
      approved_by IS NOT NULL
      AND approved_at IS NOT NULL
      AND executed_by IS NOT NULL
      AND executed_at IS NOT NULL
      AND journal_entry_id IS NOT NULL
    )
  ),
  CONSTRAINT account_transfers_reversed_metadata CHECK (
    status <> 'reversed'
    OR (
      reversed_by IS NOT NULL
      AND reversed_at IS NOT NULL
      AND reversal_journal_entry_id IS NOT NULL
      AND reversal_reason IS NOT NULL
      AND char_length(btrim(reversal_reason)) >= 3
    )
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_account_transfers_idempotency
  ON account_transfers (idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_account_transfers_journal_unique
  ON account_transfers (journal_entry_id)
  WHERE journal_entry_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_account_transfers_reversal_je_unique
  ON account_transfers (reversal_journal_entry_id)
  WHERE reversal_journal_entry_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_account_transfers_source
  ON account_transfers (source_account_id, transfer_date DESC);
CREATE INDEX IF NOT EXISTS idx_account_transfers_destination
  ON account_transfers (destination_account_id, transfer_date DESC);
CREATE INDEX IF NOT EXISTS idx_account_transfers_status_date
  ON account_transfers (status, transfer_date DESC);
CREATE INDEX IF NOT EXISTS idx_account_transfers_date
  ON account_transfers (transfer_date DESC, created_at DESC);

CREATE OR REPLACE FUNCTION guard_account_transfer_integrity()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'account_transfers records are financial history and cannot be deleted.'
      USING ERRCODE = '55000';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.transfer_number IS DISTINCT FROM OLD.transfer_number
       OR NEW.source_account_id IS DISTINCT FROM OLD.source_account_id
       OR NEW.destination_account_id IS DISTINCT FROM OLD.destination_account_id
       OR NEW.amount IS DISTINCT FROM OLD.amount
       OR NEW.transfer_date IS DISTINCT FROM OLD.transfer_date
       OR NEW.reference_number IS DISTINCT FROM OLD.reference_number
       OR NEW.reason IS DISTINCT FROM OLD.reason
       OR NEW.approval_request_id IS DISTINCT FROM OLD.approval_request_id
       OR NEW.requested_by IS DISTINCT FROM OLD.requested_by
       OR NEW.requested_at IS DISTINCT FROM OLD.requested_at
       OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'Submitted account_transfers business fields cannot be modified after creation.'
        USING ERRCODE = '55000';
    END IF;

    IF OLD.status IN ('rejected', 'cancelled', 'reversed') THEN
      RAISE EXCEPTION 'Account transfer in terminal status % cannot be modified.', OLD.status
        USING ERRCODE = '55000';
    END IF;

    IF OLD.status = 'pending_approval' THEN
      IF NEW.status NOT IN ('executed', 'rejected', 'cancelled') THEN
        RAISE EXCEPTION 'Invalid account transfer status transition from pending_approval to %.', NEW.status
          USING ERRCODE = '23514';
      END IF;
      IF NEW.status = 'executed' AND (NEW.approved_by IS NULL OR NEW.approved_by = OLD.requested_by) THEN
        RAISE EXCEPTION 'Self-approval or missing checker is forbidden on account_transfers.'
          USING ERRCODE = '23514';
      END IF;
    ELSIF OLD.status = 'executed' THEN
      IF NEW.status NOT IN ('executed', 'reversed')
         OR NEW.approved_by IS DISTINCT FROM OLD.approved_by
         OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
         OR NEW.executed_by IS DISTINCT FROM OLD.executed_by
         OR NEW.executed_at IS DISTINCT FROM OLD.executed_at
         OR NEW.journal_entry_id IS DISTINCT FROM OLD.journal_entry_id THEN
        RAISE EXCEPTION 'Executed account transfers may only attach a reversal request or transition once to reversed.'
          USING ERRCODE = '55000';
      END IF;
    END IF;

    NEW.updated_at := NOW();
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_account_transfers_guard ON account_transfers;
CREATE TRIGGER trg_account_transfers_guard
  BEFORE INSERT OR UPDATE OR DELETE ON account_transfers
  FOR EACH ROW EXECUTE FUNCTION guard_account_transfer_integrity();

-- =============================================================================
-- 6. EXPENSE VOUCHERS (expense_vouchers)
--    Lifecycle: draft -> pending_approval -> approved -> paid -> reversed
--    (plus rejected / cancelled terminal states).
--    Pending or approved vouchers NEVER reduce financial_account_transactions.
-- =============================================================================

CREATE TABLE IF NOT EXISTS expense_vouchers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  voucher_number TEXT NOT NULL UNIQUE,
  category_id UUID NOT NULL REFERENCES expense_categories(id) ON DELETE RESTRICT,
  expense_date DATE NOT NULL,
  description TEXT NOT NULL CHECK (char_length(btrim(description)) >= 3),
  amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
  payee_name TEXT NOT NULL CHECK (char_length(btrim(payee_name)) >= 2),
  payee_contact TEXT,
  payment_method TEXT CHECK (
    payment_method IN ('cash', 'bank_transfer', 'cheque', 'card', 'mobile_money', 'other')
  ),
  financial_account_id UUID REFERENCES financial_accounts(id) ON DELETE RESTRICT,
  payment_reference TEXT,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (
    status IN ('draft', 'pending_approval', 'approved', 'rejected', 'paid', 'cancelled', 'reversed')
  ),
  approval_request_id UUID UNIQUE REFERENCES finance_approval_requests(id) ON DELETE RESTRICT,
  journal_entry_id UUID REFERENCES journal_entries(id) ON DELETE RESTRICT,
  reversal_approval_request_id UUID UNIQUE REFERENCES finance_approval_requests(id) ON DELETE RESTRICT,
  reversal_journal_entry_id UUID REFERENCES journal_entries(id) ON DELETE RESTRICT,
  reversal_reason TEXT,
  created_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  requested_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  approved_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  paid_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  reversed_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  idempotency_key TEXT,
  submitted_at TIMESTAMPTZ,
  approved_at TIMESTAMPTZ,
  paid_at TIMESTAMPTZ,
  reversed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT expense_vouchers_no_self_approval CHECK (
    approved_by IS NULL OR requested_by IS NULL OR approved_by <> requested_by
  ),
  CONSTRAINT expense_vouchers_pending_metadata CHECK (
    status NOT IN ('pending_approval', 'approved', 'paid', 'reversed')
    OR (approval_request_id IS NOT NULL AND requested_by IS NOT NULL AND submitted_at IS NOT NULL)
  ),
  CONSTRAINT expense_vouchers_approved_metadata CHECK (
    status NOT IN ('approved', 'paid', 'reversed')
    OR (approved_by IS NOT NULL AND approved_at IS NOT NULL)
  ),
  CONSTRAINT expense_vouchers_paid_metadata CHECK (
    status NOT IN ('paid', 'reversed')
    OR (
      financial_account_id IS NOT NULL
      AND payment_method IS NOT NULL
      AND journal_entry_id IS NOT NULL
      AND paid_by IS NOT NULL
      AND paid_at IS NOT NULL
    )
  ),
  CONSTRAINT expense_vouchers_reversed_metadata CHECK (
    status <> 'reversed'
    OR (
      reversed_by IS NOT NULL
      AND reversed_at IS NOT NULL
      AND reversal_journal_entry_id IS NOT NULL
      AND reversal_reason IS NOT NULL
      AND char_length(btrim(reversal_reason)) >= 3
    )
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_expense_vouchers_idempotency
  ON expense_vouchers (idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_expense_vouchers_journal_unique
  ON expense_vouchers (journal_entry_id)
  WHERE journal_entry_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_expense_vouchers_reversal_je_unique
  ON expense_vouchers (reversal_journal_entry_id)
  WHERE reversal_journal_entry_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_expense_vouchers_category
  ON expense_vouchers (category_id, expense_date DESC);
CREATE INDEX IF NOT EXISTS idx_expense_vouchers_status_date
  ON expense_vouchers (status, expense_date DESC);
CREATE INDEX IF NOT EXISTS idx_expense_vouchers_date
  ON expense_vouchers (expense_date DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_expense_vouchers_payee_lower
  ON expense_vouchers (LOWER(payee_name));
CREATE INDEX IF NOT EXISTS idx_expense_vouchers_financial_account
  ON expense_vouchers (financial_account_id)
  WHERE financial_account_id IS NOT NULL;

CREATE OR REPLACE FUNCTION guard_expense_voucher_integrity()
RETURNS TRIGGER AS $$
DECLARE
  v_cat_status TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'expense_vouchers records are financial history and cannot be deleted.'
      USING ERRCODE = '55000';
  END IF;

  IF TG_OP = 'INSERT' THEN
    SELECT status INTO v_cat_status FROM expense_categories WHERE id = NEW.category_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Expense category % does not exist.', NEW.category_id
        USING ERRCODE = '23503';
    END IF;
    IF v_cat_status <> 'active' THEN
      RAISE EXCEPTION 'Inactive expense category cannot be used for new expense vouchers.'
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE rules: lock core fields once leaving draft; enforce valid status lifecycle.
  IF NEW.voucher_number IS DISTINCT FROM OLD.voucher_number
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Core identity fields of expense_vouchers cannot be modified.'
      USING ERRCODE = '55000';
  END IF;

  IF OLD.status IN ('rejected', 'cancelled', 'reversed') THEN
    RAISE EXCEPTION 'Expense voucher in terminal status % cannot be modified.', OLD.status
      USING ERRCODE = '55000';
  END IF;

  IF OLD.status = 'draft' THEN
    IF NEW.status NOT IN ('draft', 'pending_approval', 'cancelled') THEN
      RAISE EXCEPTION 'Invalid expense voucher status transition from draft to %.', NEW.status
        USING ERRCODE = '23514';
    END IF;
    IF NEW.category_id IS DISTINCT FROM OLD.category_id OR NEW.status = 'pending_approval' THEN
      SELECT status INTO v_cat_status FROM expense_categories WHERE id = NEW.category_id;
      IF NOT FOUND OR v_cat_status <> 'active' THEN
        RAISE EXCEPTION 'Inactive or missing expense category cannot be used on expense voucher submission.'
          USING ERRCODE = '23514';
      END IF;
    END IF;
  ELSE
    -- Freeze submitted business fields once voucher has left draft.
    IF NEW.category_id IS DISTINCT FROM OLD.category_id
       OR NEW.expense_date IS DISTINCT FROM OLD.expense_date
       OR NEW.description IS DISTINCT FROM OLD.description
       OR NEW.amount IS DISTINCT FROM OLD.amount
       OR NEW.payee_name IS DISTINCT FROM OLD.payee_name
       OR NEW.payee_contact IS DISTINCT FROM OLD.payee_contact
       OR NEW.approval_request_id IS DISTINCT FROM OLD.approval_request_id
       OR NEW.requested_by IS DISTINCT FROM OLD.requested_by
       OR NEW.submitted_at IS DISTINCT FROM OLD.submitted_at THEN
      RAISE EXCEPTION 'Submitted expense voucher fields cannot be altered after leaving draft status.'
        USING ERRCODE = '55000';
    END IF;

    IF OLD.status = 'pending_approval' THEN
      IF NEW.status NOT IN ('approved', 'rejected', 'cancelled') THEN
        RAISE EXCEPTION 'Invalid expense voucher status transition from pending_approval to %.', NEW.status
          USING ERRCODE = '23514';
      END IF;
      IF NEW.status = 'approved' AND (NEW.approved_by IS NULL OR NEW.approved_by = OLD.requested_by) THEN
        RAISE EXCEPTION 'Self-approval or missing checker is forbidden on expense_vouchers.'
          USING ERRCODE = '23514';
      END IF;
    ELSIF OLD.status = 'approved' THEN
      IF NEW.status NOT IN ('paid', 'cancelled')
         OR NEW.approved_by IS DISTINCT FROM OLD.approved_by
         OR NEW.approved_at IS DISTINCT FROM OLD.approved_at THEN
        RAISE EXCEPTION 'Approved expense vouchers may only transition to paid or cancelled without altering approval metadata.'
          USING ERRCODE = '55000';
      END IF;
    ELSIF OLD.status = 'paid' THEN
      IF NEW.status NOT IN ('paid', 'reversed')
         OR NEW.approved_by IS DISTINCT FROM OLD.approved_by
         OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
         OR NEW.paid_by IS DISTINCT FROM OLD.paid_by
         OR NEW.paid_at IS DISTINCT FROM OLD.paid_at
         OR NEW.financial_account_id IS DISTINCT FROM OLD.financial_account_id
         OR NEW.payment_method IS DISTINCT FROM OLD.payment_method
         OR NEW.payment_reference IS DISTINCT FROM OLD.payment_reference
         OR NEW.journal_entry_id IS DISTINCT FROM OLD.journal_entry_id THEN
        RAISE EXCEPTION 'Paid expense vouchers may only attach a reversal request or transition once to reversed.'
          USING ERRCODE = '55000';
      END IF;
    END IF;
  END IF;

  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_expense_vouchers_guard ON expense_vouchers;
CREATE TRIGGER trg_expense_vouchers_guard
  BEFORE INSERT OR UPDATE OR DELETE ON expense_vouchers
  FOR EACH ROW EXECUTE FUNCTION guard_expense_voucher_integrity();

-- =============================================================================
-- 7. EXPENSE ATTACHMENTS (expense_attachments)
--    Protected binary supporting evidence stored in PostgreSQL BYTEA (max 8 MB),
--    matching the established student/staff document durability convention.
-- =============================================================================

CREATE TABLE IF NOT EXISTS expense_attachments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  voucher_id UUID NOT NULL REFERENCES expense_vouchers(id) ON DELETE RESTRICT,
  original_filename TEXT NOT NULL CHECK (char_length(btrim(original_filename)) >= 1),
  mime_type TEXT NOT NULL CHECK (
    mime_type IN ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')
  ),
  file_size_bytes INTEGER NOT NULL CHECK (file_size_bytes > 0 AND file_size_bytes <= 8388608),
  content_bytes BYTEA NOT NULL,
  checksum_sha256 TEXT NOT NULL CHECK (char_length(checksum_sha256) = 64),
  description TEXT,
  uploaded_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  archived_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT expense_attachments_filename_safe CHECK (
    original_filename !~ '[/\\]' AND original_filename !~ '\.\.'
  )
);

CREATE INDEX IF NOT EXISTS idx_expense_attachments_voucher
  ON expense_attachments (voucher_id, created_at DESC)
  WHERE archived_at IS NULL;

CREATE OR REPLACE FUNCTION guard_expense_attachment_integrity()
RETURNS TRIGGER AS $$
DECLARE
  v_voucher_status TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'expense_attachments records cannot be hard-deleted; archive draft attachments instead.'
      USING ERRCODE = '55000';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF octet_length(NEW.content_bytes) <> NEW.file_size_bytes THEN
      RAISE EXCEPTION 'Attachment binary size (%) does not match declared file_size_bytes (%).',
        octet_length(NEW.content_bytes), NEW.file_size_bytes
        USING ERRCODE = '23514';
    END IF;
    SELECT status INTO v_voucher_status FROM expense_vouchers WHERE id = NEW.voucher_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Expense voucher % does not exist.', NEW.voucher_id
        USING ERRCODE = '23503';
    END IF;
    IF v_voucher_status NOT IN ('draft', 'pending_approval', 'approved') THEN
      RAISE EXCEPTION 'Attachments cannot be added to expense voucher in status %.', v_voucher_status
        USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE: binary bytes and identity metadata are strictly immutable; only archival allowed on drafts.
  IF NEW.voucher_id IS DISTINCT FROM OLD.voucher_id
     OR NEW.original_filename IS DISTINCT FROM OLD.original_filename
     OR NEW.mime_type IS DISTINCT FROM OLD.mime_type
     OR NEW.file_size_bytes IS DISTINCT FROM OLD.file_size_bytes
     OR NEW.content_bytes IS DISTINCT FROM OLD.content_bytes
     OR NEW.checksum_sha256 IS DISTINCT FROM OLD.checksum_sha256
     OR NEW.uploaded_by IS DISTINCT FROM OLD.uploaded_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Expense attachment content and metadata are immutable after upload.'
      USING ERRCODE = '55000';
  END IF;

  IF NEW.archived_at IS DISTINCT FROM OLD.archived_at THEN
    SELECT status INTO v_voucher_status FROM expense_vouchers WHERE id = OLD.voucher_id;
    IF v_voucher_status IN ('pending_approval', 'approved', 'paid', 'reversed') THEN
      RAISE EXCEPTION 'Evidence attachments cannot be archived once voucher is in status %.', v_voucher_status
        USING ERRCODE = '55000';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_expense_attachments_guard ON expense_attachments;
CREATE TRIGGER trg_expense_attachments_guard
  BEFORE INSERT OR UPDATE OR DELETE ON expense_attachments
  FOR EACH ROW EXECUTE FUNCTION guard_expense_attachment_integrity();
