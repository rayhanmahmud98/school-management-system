-- Module 12 / Stage 6E Part 2: Reconciliation Database Foundation.
-- Forward-only migration: preserves migrations 001-016 and all historical financial records untouched.
--
-- Reuses existing Stage 6B (014) & 6C/6D foundations without duplicating them:
--   - ledger_accounts code 5800 (Reconciliation Variance)
--   - finance_approval_requests (already supports 'reconciliation_adjustment')
--   - journal_entries (source_type 'reconciliation_adj')
--   - financial_account_transactions (source_type 'reconciliation_adj')
--   - finance_sequences (seq_key convention 'REC:YYYY' -> REC-YYYY-000001)
--   - finance.reports.read (reused for financial statement, GL, and journal viewing)
--
-- Explicitly excluded from 017:
--   - NO destructive SQL (DROP TABLE / DROP COLUMN / DELETE FROM / TRUNCATE)
--   - NO outer BEGIN; / COMMIT; (managed by server/db/migrate.ts under advisory lock)
--   - NO recreation of 014/015/016 tables or duplicate ledger accounts / approval types / source types
--   - NO fabricated historical reconciliation records, journals, or account transactions
--   - NO adjustment execution logic (implemented in Stage 6E Part 3)
--
-- IMPORTANT: Do NOT execute against production without a verified backup and staging dry run.

-- =============================================================================
-- 1. GRANULAR STAGE 6E RECONCILIATION RBAC PERMISSIONS & DEFAULT ROLE GRANTS
--    Financial statement, GL, and journal viewing reuse existing `finance.reports.read`
--    seeded in migration 008 (consistent with financeAccounting.routes.ts).
-- =============================================================================

INSERT INTO permissions (code, module, display_name, description) VALUES
  ('finance.reconciliation.read', 'Finance', 'View reconciliations', 'Inspect reconciliation sessions, statement items, match history, and adjustments.'),
  ('finance.reconciliation.create', 'Finance', 'Create reconciliations', 'Create and cancel draft financial account reconciliation sessions.'),
  ('finance.reconciliation.import', 'Finance', 'Import bank statements', 'Upload statement evidence and import or enter statement transaction lines.'),
  ('finance.reconciliation.match', 'Finance', 'Match reconciliation items', 'Match and unmatch statement lines against financial account transactions.'),
  ('finance.reconciliation.submit', 'Finance', 'Submit reconciliations', 'Submit balanced reconciliation sessions for checker review and approval.'),
  ('finance.reconciliation.approve', 'Finance', 'Approve reconciliations', 'Approve or reject reconciliation adjustments and submitted reconciliation sessions.'),
  ('finance.reconciliation.adjust', 'Finance', 'Request reconciliation adjustments', 'Create maker requests for bank charges, interest, corrections, and variance adjustments.'),
  ('finance.reconciliation.complete', 'Finance', 'Complete reconciliations', 'Finalize and lock approved reconciliation sessions.'),
  ('finance.reconciliation.reopen', 'Finance', 'Reopen reconciliations', 'Approve controlled reopening of completed reconciliation sessions with a documented reason.')
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (role_code, permission_code) VALUES
  -- admin: full Stage 6E reconciliation capabilities (still subject to non-self-approval DB guards)
  ('admin', 'finance.reconciliation.read'),
  ('admin', 'finance.reconciliation.create'),
  ('admin', 'finance.reconciliation.import'),
  ('admin', 'finance.reconciliation.match'),
  ('admin', 'finance.reconciliation.submit'),
  ('admin', 'finance.reconciliation.approve'),
  ('admin', 'finance.reconciliation.adjust'),
  ('admin', 'finance.reconciliation.complete'),
  ('admin', 'finance.reconciliation.reopen'),
  -- principal: strict checker / governance role
  ('principal', 'finance.reconciliation.read'),
  ('principal', 'finance.reconciliation.approve'),
  ('principal', 'finance.reconciliation.complete'),
  ('principal', 'finance.reconciliation.reopen'),
  -- accountant: strict maker / preparation role
  ('accountant', 'finance.reconciliation.read'),
  ('accountant', 'finance.reconciliation.create'),
  ('accountant', 'finance.reconciliation.import'),
  ('accountant', 'finance.reconciliation.match'),
  ('accountant', 'finance.reconciliation.submit'),
  ('accountant', 'finance.reconciliation.adjust')
ON CONFLICT (role_code, permission_code) DO NOTHING;

-- =============================================================================
-- 2. RECONCILIATION SEQUENCE KEY (existing finance_sequences convention)
--    Prefix 'REC' -> REC-YYYY-000001 (subsequent years initialized lazily by app).
-- =============================================================================

INSERT INTO finance_sequences (seq_key, last_value)
VALUES ('REC:' || TO_CHAR(NOW() AT TIME ZONE 'Asia/Dhaka', 'YYYY'), 0)
ON CONFLICT (seq_key) DO NOTHING;

-- =============================================================================
-- 3. EXTEND finance_approval_requests.request_type CHECK
--    Preserves all 12 existing types including 'reconciliation_adjustment' from 014.
--    Adds 'reconciliation_completion' and 'reconciliation_reopen'.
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
        'fiscal_period_reopen'
      )
    );
END $$;

-- =============================================================================
-- 4. RECONCILIATION SESSIONS (reconciliation_sessions)
--    Lifecycle: draft -> in_review -> approved -> completed -> reopened -> in_review ...
--    (plus cancelled terminal state from draft/in_review/reopened).
--    Completed sessions cannot be silently edited or hard-deleted.
-- =============================================================================

CREATE TABLE IF NOT EXISTS reconciliation_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_number TEXT NOT NULL UNIQUE CHECK (session_number ~ '^REC-[0-9]{4}-[0-9]{6,}$'),
  financial_account_id UUID NOT NULL REFERENCES financial_accounts(id) ON DELETE RESTRICT,
  period_start_date DATE NOT NULL,
  period_end_date DATE NOT NULL,
  currency_code TEXT NOT NULL CHECK (currency_code ~ '^[A-Z]{3}$'),
  statement_opening_balance NUMERIC(14, 2) NOT NULL,
  statement_closing_balance NUMERIC(14, 2) NOT NULL,
  book_opening_balance NUMERIC(14, 2) NOT NULL,
  book_closing_balance NUMERIC(14, 2) NOT NULL,
  adjusted_statement_balance NUMERIC(14, 2),
  adjusted_book_balance NUMERIC(14, 2),
  variance_amount NUMERIC(14, 2) GENERATED ALWAYS AS (statement_closing_balance - book_closing_balance) STORED,
  statement_source TEXT NOT NULL DEFAULT 'manual' CHECK (
    statement_source IN ('manual', 'csv_import', 'mixed')
  ),
  statement_reference TEXT,
  statement_import_sha256 TEXT CHECK (
    statement_import_sha256 IS NULL OR char_length(statement_import_sha256) = 64
  ),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (
    status IN ('draft', 'in_review', 'approved', 'completed', 'reopened', 'cancelled')
  ),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  notes TEXT,
  exception_reason TEXT CHECK (
    exception_reason IS NULL OR char_length(btrim(exception_reason)) >= 3
  ),
  approval_request_id UUID UNIQUE REFERENCES finance_approval_requests(id) ON DELETE RESTRICT,
  reopen_approval_request_id UUID UNIQUE REFERENCES finance_approval_requests(id) ON DELETE RESTRICT,
  reopen_reason TEXT,
  created_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  submitted_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  approved_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  completed_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  reopened_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  submitted_at TIMESTAMPTZ,
  approved_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  reopened_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT reconciliation_sessions_period_order CHECK (period_end_date >= period_start_date),
  CONSTRAINT reconciliation_sessions_no_self_approval CHECK (
    approved_by IS NULL OR submitted_by IS NULL OR approved_by <> submitted_by
  ),
  CONSTRAINT reconciliation_sessions_submitted_metadata CHECK (
    status NOT IN ('in_review', 'approved', 'completed', 'reopened')
    OR (submitted_by IS NOT NULL AND submitted_at IS NOT NULL)
  ),
  CONSTRAINT reconciliation_sessions_approved_metadata CHECK (
    status NOT IN ('approved', 'completed', 'reopened')
    OR (approved_by IS NOT NULL AND approved_at IS NOT NULL)
  ),
  CONSTRAINT reconciliation_sessions_completed_metadata CHECK (
    status <> 'completed'
    OR (completed_by IS NOT NULL AND completed_at IS NOT NULL)
  ),
  CONSTRAINT reconciliation_sessions_reopened_metadata CHECK (
    status <> 'reopened'
    OR (
      reopened_by IS NOT NULL
      AND reopened_at IS NOT NULL
      AND reopen_approval_request_id IS NOT NULL
      AND reopen_reason IS NOT NULL
      AND char_length(btrim(reopen_reason)) >= 3
    )
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_recon_sessions_active_exact
  ON reconciliation_sessions (financial_account_id, period_start_date, period_end_date)
  WHERE status IN ('draft', 'in_review', 'approved', 'reopened');
CREATE INDEX IF NOT EXISTS idx_recon_sessions_account_period
  ON reconciliation_sessions (financial_account_id, period_end_date DESC, period_start_date DESC);
CREATE INDEX IF NOT EXISTS idx_recon_sessions_status_date
  ON reconciliation_sessions (status, period_end_date DESC);
CREATE INDEX IF NOT EXISTS idx_recon_sessions_approval
  ON reconciliation_sessions (approval_request_id)
  WHERE approval_request_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_recon_sessions_reopen_approval
  ON reconciliation_sessions (reopen_approval_request_id)
  WHERE reopen_approval_request_id IS NOT NULL;

CREATE OR REPLACE FUNCTION guard_reconciliation_session_integrity()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'reconciliation_sessions records are financial history and cannot be deleted.'
      USING ERRCODE = '55000';
  END IF;

  -- Serialize active-period overlap checks per financial account without btree_gist.
  IF NEW.status IN ('draft', 'in_review', 'approved', 'reopened') THEN
    PERFORM pg_advisory_xact_lock(hashtext('school_monitor_recon:' || NEW.financial_account_id::text));

    IF EXISTS (
      SELECT 1
      FROM reconciliation_sessions rs
      WHERE rs.id <> NEW.id
        AND rs.financial_account_id = NEW.financial_account_id
        AND rs.status IN ('draft', 'in_review', 'approved', 'reopened')
        AND rs.period_start_date <= NEW.period_end_date
        AND rs.period_end_date >= NEW.period_start_date
    ) THEN
      RAISE EXCEPTION 'An active reconciliation session already overlaps period % to % for this financial account.',
        NEW.period_start_date, NEW.period_end_date
        USING ERRCODE = '23P01';
    END IF;
  END IF;

  IF TG_OP = 'INSERT' THEN
    RETURN NEW;
  END IF;

  -- Immutable identity columns across all updates.
  IF NEW.session_number IS DISTINCT FROM OLD.session_number
     OR NEW.financial_account_id IS DISTINCT FROM OLD.financial_account_id
     OR NEW.period_start_date IS DISTINCT FROM OLD.period_start_date
     OR NEW.period_end_date IS DISTINCT FROM OLD.period_end_date
     OR NEW.currency_code IS DISTINCT FROM OLD.currency_code
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Core identity fields of reconciliation_sessions cannot be modified after creation.'
      USING ERRCODE = '55000';
  END IF;

  IF NEW.version < OLD.version THEN
    RAISE EXCEPTION 'reconciliation_sessions version cannot move backward.'
      USING ERRCODE = '23514';
  END IF;

  IF OLD.status = 'cancelled' THEN
    RAISE EXCEPTION 'Cancelled reconciliation session cannot be modified.'
      USING ERRCODE = '55000';
  END IF;

  -- Enforce one-way controlled lifecycle transitions.
  IF OLD.status = 'draft' THEN
    IF NEW.status NOT IN ('draft', 'in_review', 'cancelled') THEN
      RAISE EXCEPTION 'Invalid reconciliation status transition from draft to %.', NEW.status
        USING ERRCODE = '23514';
    END IF;
  ELSIF OLD.status = 'in_review' THEN
    IF NEW.status NOT IN ('in_review', 'approved', 'draft', 'cancelled') THEN
      RAISE EXCEPTION 'Invalid reconciliation status transition from in_review to %.', NEW.status
        USING ERRCODE = '23514';
    END IF;
    IF NEW.status = 'approved' AND (NEW.approved_by IS NULL OR NEW.approved_by = OLD.submitted_by) THEN
      RAISE EXCEPTION 'Self-approval or missing checker is forbidden on reconciliation_sessions.'
        USING ERRCODE = '23514';
    END IF;
  ELSIF OLD.status = 'approved' THEN
    IF NEW.status NOT IN ('approved', 'completed', 'draft') THEN
      RAISE EXCEPTION 'Invalid reconciliation status transition from approved to %.', NEW.status
        USING ERRCODE = '23514';
    END IF;
    IF NEW.status = 'completed' AND (
         NEW.approved_by IS DISTINCT FROM OLD.approved_by
         OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
       ) THEN
      RAISE EXCEPTION 'Approval metadata cannot be modified when completing a reconciliation session.'
        USING ERRCODE = '55000';
    END IF;
  ELSIF OLD.status = 'completed' THEN
    IF NEW.status <> 'reopened' THEN
      RAISE EXCEPTION 'Completed reconciliation sessions are locked and may only transition to reopened with approval.'
        USING ERRCODE = '55000';
    END IF;
    IF NEW.statement_opening_balance IS DISTINCT FROM OLD.statement_opening_balance
       OR NEW.statement_closing_balance IS DISTINCT FROM OLD.statement_closing_balance
       OR NEW.book_opening_balance IS DISTINCT FROM OLD.book_opening_balance
       OR NEW.book_closing_balance IS DISTINCT FROM OLD.book_closing_balance
       OR NEW.adjusted_statement_balance IS DISTINCT FROM OLD.adjusted_statement_balance
       OR NEW.adjusted_book_balance IS DISTINCT FROM OLD.adjusted_book_balance
       OR NEW.statement_source IS DISTINCT FROM OLD.statement_source
       OR NEW.statement_reference IS DISTINCT FROM OLD.statement_reference
       OR NEW.statement_import_sha256 IS DISTINCT FROM OLD.statement_import_sha256
       OR NEW.completed_by IS DISTINCT FROM OLD.completed_by
       OR NEW.completed_at IS DISTINCT FROM OLD.completed_at THEN
      RAISE EXCEPTION 'Reopening a completed reconciliation session must preserve historical completed balances and metadata.'
        USING ERRCODE = '55000';
    END IF;
  ELSIF OLD.status = 'reopened' THEN
    IF NEW.status NOT IN ('reopened', 'in_review', 'cancelled') THEN
      RAISE EXCEPTION 'Invalid reconciliation status transition from reopened to %.', NEW.status
        USING ERRCODE = '23514';
    END IF;
  END IF;

  -- Lock statement/balance figures outside editable states (draft, reopened).
  IF OLD.status NOT IN ('draft', 'reopened') AND NEW.status NOT IN ('draft', 'reopened') THEN
    IF NEW.statement_opening_balance IS DISTINCT FROM OLD.statement_opening_balance
       OR NEW.statement_closing_balance IS DISTINCT FROM OLD.statement_closing_balance
       OR NEW.statement_source IS DISTINCT FROM OLD.statement_source
       OR NEW.statement_reference IS DISTINCT FROM OLD.statement_reference
       OR NEW.statement_import_sha256 IS DISTINCT FROM OLD.statement_import_sha256 THEN
      RAISE EXCEPTION 'Statement balances and source metadata cannot be modified while session is in status %.', OLD.status
        USING ERRCODE = '55000';
    END IF;
  END IF;

  -- Monotonically increment optimistic concurrency version.
  IF NEW.version = OLD.version THEN
    NEW.version := OLD.version + 1;
  END IF;

  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_recon_sessions_guard ON reconciliation_sessions;
CREATE TRIGGER trg_recon_sessions_guard
  BEFORE INSERT OR UPDATE OR DELETE ON reconciliation_sessions
  FOR EACH ROW EXECUTE FUNCTION guard_reconciliation_session_integrity();

-- =============================================================================
-- 5. STATEMENT EVIDENCE ATTACHMENTS (reconciliation_statement_attachments)
--    Protected binary bank/MFS statements stored in PostgreSQL BYTEA (max 8 MB),
--    matching expense_attachments in migration 016.
--    Binary content_bytes must never be selected in normal session responses.
-- =============================================================================

CREATE TABLE IF NOT EXISTS reconciliation_statement_attachments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID NOT NULL REFERENCES reconciliation_sessions(id) ON DELETE RESTRICT,
  original_filename TEXT NOT NULL CHECK (char_length(btrim(original_filename)) >= 1),
  mime_type TEXT NOT NULL CHECK (
    mime_type IN ('application/pdf', 'text/csv', 'application/csv', 'image/jpeg', 'image/png', 'image/webp')
  ),
  file_size_bytes INTEGER NOT NULL CHECK (file_size_bytes > 0 AND file_size_bytes <= 8388608),
  content_bytes BYTEA NOT NULL,
  checksum_sha256 TEXT NOT NULL CHECK (char_length(checksum_sha256) = 64),
  description TEXT,
  uploaded_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  archived_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT recon_attachments_filename_safe CHECK (
    original_filename !~ '[/\\]' AND original_filename !~ '\.\.'
  )
);

CREATE INDEX IF NOT EXISTS idx_recon_attachments_session
  ON reconciliation_statement_attachments (session_id, created_at DESC)
  WHERE archived_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_recon_attachments_checksum
  ON reconciliation_statement_attachments (session_id, checksum_sha256);

CREATE OR REPLACE FUNCTION guard_reconciliation_attachment_integrity()
RETURNS TRIGGER AS $$
DECLARE
  v_session_status TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'reconciliation_statement_attachments cannot be hard-deleted; archive draft attachments instead.'
      USING ERRCODE = '55000';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF octet_length(NEW.content_bytes) <> NEW.file_size_bytes THEN
      RAISE EXCEPTION 'Statement attachment binary size (%) does not match declared file_size_bytes (%).',
        octet_length(NEW.content_bytes), NEW.file_size_bytes
        USING ERRCODE = '23514';
    END IF;
    SELECT status INTO v_session_status FROM reconciliation_sessions WHERE id = NEW.session_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Reconciliation session % does not exist.', NEW.session_id
        USING ERRCODE = '23503';
    END IF;
    IF v_session_status NOT IN ('draft', 'reopened') THEN
      RAISE EXCEPTION 'Statement evidence cannot be uploaded to reconciliation session in status %.', v_session_status
        USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.session_id IS DISTINCT FROM OLD.session_id
     OR NEW.original_filename IS DISTINCT FROM OLD.original_filename
     OR NEW.mime_type IS DISTINCT FROM OLD.mime_type
     OR NEW.file_size_bytes IS DISTINCT FROM OLD.file_size_bytes
     OR NEW.content_bytes IS DISTINCT FROM OLD.content_bytes
     OR NEW.checksum_sha256 IS DISTINCT FROM OLD.checksum_sha256
     OR NEW.uploaded_by IS DISTINCT FROM OLD.uploaded_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Statement attachment content and metadata are immutable after upload.'
      USING ERRCODE = '55000';
  END IF;

  IF NEW.archived_at IS DISTINCT FROM OLD.archived_at THEN
    SELECT status INTO v_session_status FROM reconciliation_sessions WHERE id = OLD.session_id;
    IF v_session_status NOT IN ('draft', 'reopened') THEN
      RAISE EXCEPTION 'Statement evidence cannot be archived while session is in status %.', v_session_status
        USING ERRCODE = '55000';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_recon_attachments_guard ON reconciliation_statement_attachments;
CREATE TRIGGER trg_recon_attachments_guard
  BEFORE INSERT OR UPDATE OR DELETE ON reconciliation_statement_attachments
  FOR EACH ROW EXECUTE FUNCTION guard_reconciliation_attachment_integrity();

-- =============================================================================
-- 6. STATEMENT TRANSACTION ITEMS (reconciliation_statement_items)
--    Imported or manually entered bank/MFS lines.
--    Does NOT assume unique external references exist on bank statements.
--    Uses duplicate_fingerprint (including occurrence_index for legitimate repeats)
--    to detect accidental duplicate imports without discarding genuine repeats.
-- =============================================================================

CREATE TABLE IF NOT EXISTS reconciliation_statement_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID NOT NULL REFERENCES reconciliation_sessions(id) ON DELETE RESTRICT,
  statement_date DATE NOT NULL,
  description TEXT NOT NULL CHECK (char_length(btrim(description)) >= 1),
  external_reference TEXT,
  signed_amount NUMERIC(14, 2) NOT NULL CHECK (signed_amount <> 0),
  running_balance NUMERIC(14, 2),
  import_row_number INTEGER CHECK (import_row_number IS NULL OR import_row_number > 0),
  entry_source TEXT NOT NULL DEFAULT 'manual' CHECK (entry_source IN ('manual', 'csv_import')),
  attachment_id UUID REFERENCES reconciliation_statement_attachments(id) ON DELETE RESTRICT,
  occurrence_index INTEGER NOT NULL DEFAULT 1 CHECK (occurrence_index >= 1),
  duplicate_fingerprint TEXT NOT NULL CHECK (char_length(duplicate_fingerprint) = 64),
  raw_source_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  match_status TEXT NOT NULL DEFAULT 'unmatched' CHECK (
    match_status IN (
      'unmatched',
      'matched',
      'adjusted',
      'timing_difference',
      'exception_accepted'
    )
  ),
  notes TEXT,
  created_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_recon_stmt_items_dedup
  ON reconciliation_statement_items (session_id, duplicate_fingerprint);
CREATE UNIQUE INDEX IF NOT EXISTS idx_recon_stmt_items_session_row
  ON reconciliation_statement_items (session_id, import_row_number)
  WHERE import_row_number IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_recon_stmt_items_session_date
  ON reconciliation_statement_items (session_id, statement_date ASC, import_row_number ASC NULLS LAST);
CREATE INDEX IF NOT EXISTS idx_recon_stmt_items_status
  ON reconciliation_statement_items (session_id, match_status);
CREATE INDEX IF NOT EXISTS idx_recon_stmt_items_ext_ref
  ON reconciliation_statement_items (session_id, LOWER(external_reference))
  WHERE external_reference IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_recon_stmt_items_attachment
  ON reconciliation_statement_items (attachment_id)
  WHERE attachment_id IS NOT NULL;

CREATE OR REPLACE FUNCTION guard_reconciliation_statement_item_integrity()
RETURNS TRIGGER AS $$
DECLARE
  v_session_status TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'reconciliation_statement_items are preserved statement evidence and cannot be deleted.'
      USING ERRCODE = '55000';
  END IF;

  IF TG_OP = 'INSERT' THEN
    SELECT status INTO v_session_status FROM reconciliation_sessions WHERE id = NEW.session_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Reconciliation session % does not exist.', NEW.session_id
        USING ERRCODE = '23503';
    END IF;
    IF v_session_status NOT IN ('draft', 'reopened') THEN
      RAISE EXCEPTION 'Statement items cannot be added while reconciliation session is in status %.', v_session_status
        USING ERRCODE = '55000';
    END IF;
    IF NEW.attachment_id IS NOT NULL THEN
      IF NOT EXISTS (
        SELECT 1 FROM reconciliation_statement_attachments a
        WHERE a.id = NEW.attachment_id AND a.session_id = NEW.session_id
      ) THEN
        RAISE EXCEPTION 'Statement item attachment must belong to the same reconciliation session.'
          USING ERRCODE = '23514';
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  -- Original statement line evidence is strictly immutable after insertion.
  IF NEW.session_id IS DISTINCT FROM OLD.session_id
     OR NEW.statement_date IS DISTINCT FROM OLD.statement_date
     OR NEW.description IS DISTINCT FROM OLD.description
     OR NEW.external_reference IS DISTINCT FROM OLD.external_reference
     OR NEW.signed_amount IS DISTINCT FROM OLD.signed_amount
     OR NEW.running_balance IS DISTINCT FROM OLD.running_balance
     OR NEW.import_row_number IS DISTINCT FROM OLD.import_row_number
     OR NEW.entry_source IS DISTINCT FROM OLD.entry_source
     OR NEW.attachment_id IS DISTINCT FROM OLD.attachment_id
     OR NEW.occurrence_index IS DISTINCT FROM OLD.occurrence_index
     OR NEW.duplicate_fingerprint IS DISTINCT FROM OLD.duplicate_fingerprint
     OR NEW.raw_source_json IS DISTINCT FROM OLD.raw_source_json
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Original bank/MFS statement evidence fields cannot be modified after import.'
      USING ERRCODE = '55000';
  END IF;

  SELECT status INTO v_session_status FROM reconciliation_sessions WHERE id = OLD.session_id;
  IF v_session_status NOT IN ('draft', 'reopened') THEN
    RAISE EXCEPTION 'Statement item match status cannot be changed while session is in status %.', v_session_status
      USING ERRCODE = '55000';
  END IF;

  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_recon_stmt_items_guard ON reconciliation_statement_items;
CREATE TRIGGER trg_recon_stmt_items_guard
  BEFORE INSERT OR UPDATE OR DELETE ON reconciliation_statement_items
  FOR EACH ROW EXECUTE FUNCTION guard_reconciliation_statement_item_integrity();

-- =============================================================================
-- 7. MATCHING HISTORY (reconciliation_matches)
--    Auditable 1-to-1 matching between statement items and financial_account_transactions.
--    Preserves full match/unmatch lineage; prevents double-matching and cross-account matches.
--    NEVER modifies financial_account_transactions.
-- =============================================================================

CREATE TABLE IF NOT EXISTS reconciliation_matches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID NOT NULL REFERENCES reconciliation_sessions(id) ON DELETE RESTRICT,
  statement_item_id UUID NOT NULL REFERENCES reconciliation_statement_items(id) ON DELETE RESTRICT,
  financial_account_id UUID NOT NULL REFERENCES financial_accounts(id) ON DELETE RESTRICT,
  account_transaction_id UUID NOT NULL REFERENCES financial_account_transactions(id) ON DELETE RESTRICT,
  match_method TEXT NOT NULL CHECK (match_method IN ('auto_exact', 'manual')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'unmatched')),
  match_reason TEXT,
  matched_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  matched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  unmatched_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  unmatched_at TIMESTAMPTZ,
  unmatch_reason TEXT,
  CONSTRAINT reconciliation_matches_unmatch_metadata CHECK (
    status <> 'unmatched'
    OR (
      unmatched_by IS NOT NULL
      AND unmatched_at IS NOT NULL
      AND unmatch_reason IS NOT NULL
      AND char_length(btrim(unmatch_reason)) >= 3
    )
  )
);

-- Strict 1-to-1 active matching uniqueness (unmatched historical rows remain preserved).
CREATE UNIQUE INDEX IF NOT EXISTS idx_recon_matches_active_stmt
  ON reconciliation_matches (statement_item_id)
  WHERE status = 'active';
CREATE UNIQUE INDEX IF NOT EXISTS idx_recon_matches_active_tx
  ON reconciliation_matches (account_transaction_id)
  WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_recon_matches_session_status
  ON reconciliation_matches (session_id, status, matched_at DESC);
CREATE INDEX IF NOT EXISTS idx_recon_matches_account_tx
  ON reconciliation_matches (account_transaction_id, matched_at DESC);
CREATE INDEX IF NOT EXISTS idx_recon_matches_stmt_item
  ON reconciliation_matches (statement_item_id, matched_at DESC);

CREATE OR REPLACE FUNCTION guard_reconciliation_match_integrity()
RETURNS TRIGGER AS $$
DECLARE
  v_session RECORD;
  v_item_session_id UUID;
  v_tx_account_id UUID;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'reconciliation_matches records are immutable match history and cannot be deleted.'
      USING ERRCODE = '55000';
  END IF;

  IF TG_OP = 'INSERT' THEN
    SELECT id, financial_account_id, status
    INTO v_session
    FROM reconciliation_sessions
    WHERE id = NEW.session_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Reconciliation session % does not exist.', NEW.session_id
        USING ERRCODE = '23503';
    END IF;

    IF v_session.status NOT IN ('draft', 'reopened') THEN
      RAISE EXCEPTION 'Matches cannot be created while reconciliation session is in status %.', v_session.status
        USING ERRCODE = '55000';
    END IF;

    IF v_session.financial_account_id <> NEW.financial_account_id THEN
      RAISE EXCEPTION 'Cross-account match rejected: match financial_account_id does not match session account.'
        USING ERRCODE = '23514';
    END IF;

    SELECT session_id INTO v_item_session_id
    FROM reconciliation_statement_items
    WHERE id = NEW.statement_item_id;

    IF NOT FOUND OR v_item_session_id <> NEW.session_id THEN
      RAISE EXCEPTION 'Statement item must belong to the same reconciliation session.'
        USING ERRCODE = '23514';
    END IF;

    SELECT financial_account_id INTO v_tx_account_id
    FROM financial_account_transactions
    WHERE id = NEW.account_transaction_id;

    IF NOT FOUND OR v_tx_account_id <> NEW.financial_account_id THEN
      RAISE EXCEPTION 'Cross-account match rejected: book transaction belongs to a different financial account.'
        USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

  -- UPDATE: allow only one-way active -> unmatched transition while session is editable.
  IF NEW.session_id IS DISTINCT FROM OLD.session_id
     OR NEW.statement_item_id IS DISTINCT FROM OLD.statement_item_id
     OR NEW.financial_account_id IS DISTINCT FROM OLD.financial_account_id
     OR NEW.account_transaction_id IS DISTINCT FROM OLD.account_transaction_id
     OR NEW.match_method IS DISTINCT FROM OLD.match_method
     OR NEW.match_reason IS DISTINCT FROM OLD.match_reason
     OR NEW.matched_by IS DISTINCT FROM OLD.matched_by
     OR NEW.matched_at IS DISTINCT FROM OLD.matched_at THEN
    RAISE EXCEPTION 'Original match attributes cannot be modified; unmatch and record a new match instead.'
      USING ERRCODE = '55000';
  END IF;

  IF OLD.status = 'unmatched' THEN
    RAISE EXCEPTION 'Unmatched reconciliation history rows are terminal and cannot be modified.'
      USING ERRCODE = '55000';
  END IF;

  IF NEW.status <> 'unmatched' THEN
    RAISE EXCEPTION 'Active reconciliation matches may only transition to unmatched.'
      USING ERRCODE = '23514';
  END IF;

  SELECT status INTO v_session FROM reconciliation_sessions WHERE id = OLD.session_id;
  IF v_session.status NOT IN ('draft', 'reopened') THEN
    RAISE EXCEPTION 'Matches cannot be unmatched while reconciliation session is in status %.', v_session.status
      USING ERRCODE = '55000';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_recon_matches_guard ON reconciliation_matches;
CREATE TRIGGER trg_recon_matches_guard
  BEFORE INSERT OR UPDATE OR DELETE ON reconciliation_matches
  FOR EACH ROW EXECUTE FUNCTION guard_reconciliation_match_integrity();

-- =============================================================================
-- 8. RECONCILIATION ADJUSTMENTS (reconciliation_adjustments)
--    Traceable links to finance_approval_requests, journal_entries,
--    financial_account_transactions, and reversal references.
--    No postings executed in this migration (Stage 6E Part 3 handles execution).
-- =============================================================================

CREATE TABLE IF NOT EXISTS reconciliation_adjustments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID NOT NULL REFERENCES reconciliation_sessions(id) ON DELETE RESTRICT,
  statement_item_id UUID REFERENCES reconciliation_statement_items(id) ON DELETE RESTRICT,
  adjustment_type TEXT NOT NULL CHECK (
    adjustment_type IN (
      'bank_charge',
      'interest_income',
      'cash_overage',
      'cash_shortage',
      'timing_correction',
      'opening_balance_correction',
      'other'
    )
  ),
  direction TEXT NOT NULL CHECK (direction IN ('inflow', 'outflow')),
  amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
  signed_amount NUMERIC(14, 2) GENERATED ALWAYS AS (
    CASE WHEN direction = 'inflow' THEN amount ELSE -amount END
  ) STORED,
  counterpart_ledger_account_id UUID NOT NULL REFERENCES ledger_accounts(id) ON DELETE RESTRICT,
  adjustment_date DATE NOT NULL,
  description TEXT NOT NULL CHECK (char_length(btrim(description)) >= 3),
  status TEXT NOT NULL DEFAULT 'pending_approval' CHECK (
    status IN ('pending_approval', 'posted', 'rejected', 'cancelled', 'reversed')
  ),
  approval_request_id UUID NOT NULL UNIQUE REFERENCES finance_approval_requests(id) ON DELETE RESTRICT,
  journal_entry_id UUID REFERENCES journal_entries(id) ON DELETE RESTRICT,
  account_transaction_id UUID REFERENCES financial_account_transactions(id) ON DELETE RESTRICT,
  reversal_of_adjustment_id UUID REFERENCES reconciliation_adjustments(id) ON DELETE RESTRICT,
  reversal_journal_entry_id UUID REFERENCES journal_entries(id) ON DELETE RESTRICT,
  reversal_reason TEXT,
  idempotency_key TEXT,
  requested_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  reversed_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  approved_at TIMESTAMPTZ,
  posted_at TIMESTAMPTZ,
  reversed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT reconciliation_adjustments_no_self_approval CHECK (
    approved_by IS NULL OR approved_by <> requested_by
  ),
  CONSTRAINT reconciliation_adjustments_no_self_reversal CHECK (
    reversal_of_adjustment_id IS NULL OR reversal_of_adjustment_id <> id
  ),
  CONSTRAINT reconciliation_adjustments_posted_metadata CHECK (
    status NOT IN ('posted', 'reversed')
    OR (
      approved_by IS NOT NULL
      AND approved_at IS NOT NULL
      AND posted_at IS NOT NULL
      AND journal_entry_id IS NOT NULL
      AND account_transaction_id IS NOT NULL
    )
  ),
  CONSTRAINT reconciliation_adjustments_reversed_metadata CHECK (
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

CREATE UNIQUE INDEX IF NOT EXISTS idx_recon_adj_idempotency
  ON reconciliation_adjustments (idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_recon_adj_journal_unique
  ON reconciliation_adjustments (journal_entry_id)
  WHERE journal_entry_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_recon_adj_acct_tx_unique
  ON reconciliation_adjustments (account_transaction_id)
  WHERE account_transaction_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_recon_adj_reversal_je_unique
  ON reconciliation_adjustments (reversal_journal_entry_id)
  WHERE reversal_journal_entry_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_recon_adj_reversal_of_unique
  ON reconciliation_adjustments (reversal_of_adjustment_id)
  WHERE reversal_of_adjustment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_recon_adj_session_status
  ON reconciliation_adjustments (session_id, status, adjustment_date DESC);
CREATE INDEX IF NOT EXISTS idx_recon_adj_stmt_item
  ON reconciliation_adjustments (statement_item_id)
  WHERE statement_item_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_recon_adj_counterpart_ledger
  ON reconciliation_adjustments (counterpart_ledger_account_id);

CREATE OR REPLACE FUNCTION guard_reconciliation_adjustment_integrity()
RETURNS TRIGGER AS $$
DECLARE
  v_session_status TEXT;
  v_item_session_id UUID;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'reconciliation_adjustments records are financial history and cannot be deleted.'
      USING ERRCODE = '55000';
  END IF;

  IF TG_OP = 'INSERT' THEN
    SELECT status INTO v_session_status FROM reconciliation_sessions WHERE id = NEW.session_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Reconciliation session % does not exist.', NEW.session_id
        USING ERRCODE = '23503';
    END IF;
    IF v_session_status NOT IN ('draft', 'reopened') THEN
      RAISE EXCEPTION 'Adjustments cannot be created while reconciliation session is in status %.', v_session_status
        USING ERRCODE = '55000';
    END IF;
    IF NEW.statement_item_id IS NOT NULL THEN
      SELECT session_id INTO v_item_session_id
      FROM reconciliation_statement_items
      WHERE id = NEW.statement_item_id;
      IF NOT FOUND OR v_item_session_id <> NEW.session_id THEN
        RAISE EXCEPTION 'Adjustment statement item must belong to the same reconciliation session.'
          USING ERRCODE = '23514';
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  -- Submitted business fields are immutable across updates.
  IF NEW.session_id IS DISTINCT FROM OLD.session_id
     OR NEW.statement_item_id IS DISTINCT FROM OLD.statement_item_id
     OR NEW.adjustment_type IS DISTINCT FROM OLD.adjustment_type
     OR NEW.direction IS DISTINCT FROM OLD.direction
     OR NEW.amount IS DISTINCT FROM OLD.amount
     OR NEW.counterpart_ledger_account_id IS DISTINCT FROM OLD.counterpart_ledger_account_id
     OR NEW.adjustment_date IS DISTINCT FROM OLD.adjustment_date
     OR NEW.description IS DISTINCT FROM OLD.description
     OR NEW.approval_request_id IS DISTINCT FROM OLD.approval_request_id
     OR NEW.reversal_of_adjustment_id IS DISTINCT FROM OLD.reversal_of_adjustment_id
     OR NEW.requested_by IS DISTINCT FROM OLD.requested_by
     OR NEW.requested_at IS DISTINCT FROM OLD.requested_at
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Submitted reconciliation adjustment fields cannot be modified after creation.'
      USING ERRCODE = '55000';
  END IF;

  IF OLD.status IN ('rejected', 'cancelled', 'reversed') THEN
    RAISE EXCEPTION 'Reconciliation adjustment in terminal status % cannot be modified.', OLD.status
      USING ERRCODE = '55000';
  END IF;

  IF OLD.status = 'pending_approval' THEN
    IF NEW.status NOT IN ('posted', 'rejected', 'cancelled') THEN
      RAISE EXCEPTION 'Invalid reconciliation adjustment transition from pending_approval to %.', NEW.status
        USING ERRCODE = '23514';
    END IF;
    IF NEW.status = 'posted' AND (NEW.approved_by IS NULL OR NEW.approved_by = OLD.requested_by) THEN
      RAISE EXCEPTION 'Self-approval or missing checker is forbidden on reconciliation_adjustments.'
        USING ERRCODE = '23514';
    END IF;
  ELSIF OLD.status = 'posted' THEN
    IF NEW.status NOT IN ('posted', 'reversed')
       OR NEW.approved_by IS DISTINCT FROM OLD.approved_by
       OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
       OR NEW.posted_at IS DISTINCT FROM OLD.posted_at
       OR NEW.journal_entry_id IS DISTINCT FROM OLD.journal_entry_id
       OR NEW.account_transaction_id IS DISTINCT FROM OLD.account_transaction_id THEN
      RAISE EXCEPTION 'Posted reconciliation adjustments may only transition once to reversed without altering posting metadata.'
        USING ERRCODE = '55000';
    END IF;
  END IF;

  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_recon_adjustments_guard ON reconciliation_adjustments;
CREATE TRIGGER trg_recon_adjustments_guard
  BEFORE INSERT OR UPDATE OR DELETE ON reconciliation_adjustments
  FOR EACH ROW EXECUTE FUNCTION guard_reconciliation_adjustment_integrity();
