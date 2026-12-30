-- Module 12 / Stage 6F Part 1: CSV Payment Import Foundation (Batches & Rows).
-- Forward-only migration: preserves migrations 001-017 and all historical financial records untouched.
--
-- Design guarantees:
--   - NO destructive SQL (DROP TABLE / DROP COLUMN / DELETE FROM / TRUNCATE)
--   - NO outer BEGIN; / COMMIT; (managed by server/db/migrate.ts under advisory lock)
--   - NO duplicate payment engine, ledger, receipt table, or approval engine
--   - Exact NUMERIC(14,2) monetary storage; strict all-or-nothing execution invariants at DB level
--   - Reuses finance_sequences ('IMP:YYYY' -> IMP-YYYY-000001) and existing audit_logs
--   - Preserves original import evidence & failure history permanently (NO DELETE)
--   - Extends fee_payments additively with import_batch_id and payment_source 'batch_import'
--
-- IMPORTANT: Do NOT execute against production without a verified backup and staging dry run.

-- =============================================================================
-- 1. GRANULAR STAGE 6F PAYMENT IMPORT RBAC PERMISSIONS & DEFAULT ROLE GRANTS
-- =============================================================================

INSERT INTO permissions (code, module, display_name, description) VALUES
  ('finance.imports.read', 'Finance', 'View payment imports', 'Inspect CSV payment import batches, row validation results, and execution history.'),
  ('finance.imports.create', 'Finance', 'Upload & preview payment imports', 'Upload CSV payment files, run dry-run validation previews, and cancel draft/blocked batches.'),
  ('finance.imports.execute', 'Finance', 'Execute payment imports', 'Confirm and atomically commit validated all-or-nothing CSV payment import batches.')
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (role_code, permission_code) VALUES
  -- admin: full payment import workflow
  ('admin', 'finance.imports.read'),
  ('admin', 'finance.imports.create'),
  ('admin', 'finance.imports.execute'),
  -- principal: oversight read access
  ('principal', 'finance.imports.read'),
  -- accountant: operational upload, preview, and confirmed execution
  ('accountant', 'finance.imports.read'),
  ('accountant', 'finance.imports.create'),
  ('accountant', 'finance.imports.execute')
ON CONFLICT (role_code, permission_code) DO NOTHING;

-- =============================================================================
-- 2. IMPORT BATCH SEQUENCE KEY (existing finance_sequences convention)
--    Prefix 'IMP' -> IMP-YYYY-000001
-- =============================================================================

INSERT INTO finance_sequences (seq_key, last_value)
VALUES ('IMP:' || TO_CHAR(NOW() AT TIME ZONE 'Asia/Dhaka', 'YYYY'), 0)
ON CONFLICT (seq_key) DO NOTHING;

-- =============================================================================
-- 3. PAYMENT IMPORT BATCHES (Immutable history & strict all-or-nothing guard)
-- =============================================================================

CREATE TABLE IF NOT EXISTS payment_import_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_number TEXT NOT NULL UNIQUE,
  original_filename TEXT NOT NULL,
  csv_sha256 CHAR(64) NOT NULL,
  uploaded_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  financial_account_id UUID NOT NULL REFERENCES financial_accounts(id) ON DELETE RESTRICT,
  import_date DATE NOT NULL,
  fiscal_period_code TEXT,
  default_payment_method TEXT NOT NULL CHECK (
    default_payment_method IN ('cash', 'bank_transfer', 'cheque', 'card', 'mobile_money', 'other')
  ),
  total_rows INTEGER NOT NULL DEFAULT 0,
  valid_rows INTEGER NOT NULL DEFAULT 0,
  invalid_rows INTEGER NOT NULL DEFAULT 0,
  duplicate_rows INTEGER NOT NULL DEFAULT 0,
  total_valid_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'previewed' CHECK (
    status IN ('previewed', 'blocked', 'executed', 'failed', 'cancelled')
  ),
  processing_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  idempotency_key TEXT,
  failure_reason TEXT,
  executed_by UUID REFERENCES users(id) ON DELETE SET NULL,
  executed_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT payment_import_batches_sha256_hex CHECK (csv_sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT payment_import_batches_counts_nonneg CHECK (
    total_rows >= 0 AND valid_rows >= 0 AND invalid_rows >= 0 AND duplicate_rows >= 0
  ),
  CONSTRAINT payment_import_batches_counts_sum CHECK (
    total_rows = valid_rows + invalid_rows + duplicate_rows
  ),
  CONSTRAINT payment_import_batches_amount_nonneg CHECK (total_valid_amount >= 0),
  CONSTRAINT payment_import_batches_executed_all_valid CHECK (
    status <> 'executed'
    OR (invalid_rows = 0 AND duplicate_rows = 0 AND valid_rows > 0 AND executed_at IS NOT NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_import_batches_idempotency
  ON payment_import_batches (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- Prevent executing the exact same CSV file twice against the same financial account.
CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_import_batches_executed_sha_unique
  ON payment_import_batches (financial_account_id, csv_sha256)
  WHERE status = 'executed';

CREATE INDEX IF NOT EXISTS idx_payment_import_batches_status_created
  ON payment_import_batches (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_payment_import_batches_account_date
  ON payment_import_batches (financial_account_id, import_date DESC);

CREATE OR REPLACE FUNCTION guard_payment_import_batch_mutation()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'payment_import_batches records are permanent audit history and cannot be deleted.'
      USING ERRCODE = '55000';
  END IF;

  IF NEW.batch_number IS DISTINCT FROM OLD.batch_number
     OR NEW.original_filename IS DISTINCT FROM OLD.original_filename
     OR NEW.csv_sha256 IS DISTINCT FROM OLD.csv_sha256
     OR NEW.financial_account_id IS DISTINCT FROM OLD.financial_account_id
     OR NEW.import_date IS DISTINCT FROM OLD.import_date
     OR NEW.default_payment_method IS DISTINCT FROM OLD.default_payment_method
     OR NEW.total_rows IS DISTINCT FROM OLD.total_rows
     OR NEW.valid_rows IS DISTINCT FROM OLD.valid_rows
     OR NEW.invalid_rows IS DISTINCT FROM OLD.invalid_rows
     OR NEW.duplicate_rows IS DISTINCT FROM OLD.duplicate_rows
     OR NEW.total_valid_amount IS DISTINCT FROM OLD.total_valid_amount
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Core immutable fields of payment_import_batches cannot be modified.'
      USING ERRCODE = '55000';
  END IF;

  IF OLD.status IN ('executed', 'cancelled') AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'payment_import_batches in terminal status % cannot transition to %.', OLD.status, NEW.status
      USING ERRCODE = '55000';
  END IF;

  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_payment_import_batches_guard ON payment_import_batches;
CREATE TRIGGER trg_payment_import_batches_guard
  BEFORE UPDATE OR DELETE ON payment_import_batches
  FOR EACH ROW EXECUTE FUNCTION guard_payment_import_batch_mutation();

-- =============================================================================
-- 4. PAYMENT IMPORT ROWS (Original evidence, validation outcome & payment link)
-- =============================================================================

CREATE TABLE IF NOT EXISTS payment_import_rows (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id UUID NOT NULL REFERENCES payment_import_batches(id) ON DELETE RESTRICT,
  row_number INTEGER NOT NULL CHECK (row_number >= 2),
  raw_data JSONB NOT NULL,
  student_identifier TEXT,
  resolved_student_id UUID REFERENCES students(id) ON DELETE RESTRICT,
  payment_amount NUMERIC(14, 2) CHECK (payment_amount IS NULL OR payment_amount > 0),
  payment_date DATE,
  payment_method TEXT CHECK (
    payment_method IS NULL
    OR payment_method IN ('cash', 'bank_transfer', 'cheque', 'card', 'mobile_money', 'other')
  ),
  external_reference TEXT,
  payer_name TEXT,
  payer_relation TEXT,
  notes TEXT,
  validation_status TEXT NOT NULL CHECK (
    validation_status IN ('valid', 'invalid', 'duplicate')
  ),
  validation_errors JSONB NOT NULL DEFAULT '[]'::jsonb,
  duplicate_fingerprint CHAR(64),
  processing_status TEXT NOT NULL DEFAULT 'pending' CHECK (
    processing_status IN ('pending', 'committed', 'rolled_back', 'skipped_blocked')
  ),
  payment_id UUID REFERENCES fee_payments(id) ON DELETE RESTRICT,
  receipt_number TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT payment_import_rows_batch_row_unique UNIQUE (batch_id, row_number),
  CONSTRAINT payment_import_rows_fingerprint_hex CHECK (
    duplicate_fingerprint IS NULL OR duplicate_fingerprint ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT payment_import_rows_committed_requires_payment CHECK (
    processing_status <> 'committed' OR payment_id IS NOT NULL
  )
);

CREATE INDEX IF NOT EXISTS idx_payment_import_rows_batch_validation
  ON payment_import_rows (batch_id, validation_status, row_number);

CREATE INDEX IF NOT EXISTS idx_payment_import_rows_fingerprint
  ON payment_import_rows (duplicate_fingerprint)
  WHERE duplicate_fingerprint IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_payment_import_rows_payment
  ON payment_import_rows (payment_id)
  WHERE payment_id IS NOT NULL;

CREATE OR REPLACE FUNCTION guard_payment_import_row_mutation()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'payment_import_rows records are permanent audit history and cannot be deleted.'
      USING ERRCODE = '55000';
  END IF;

  IF NEW.batch_id IS DISTINCT FROM OLD.batch_id
     OR NEW.row_number IS DISTINCT FROM OLD.row_number
     OR NEW.raw_data IS DISTINCT FROM OLD.raw_data
     OR NEW.student_identifier IS DISTINCT FROM OLD.student_identifier
     OR NEW.payment_amount IS DISTINCT FROM OLD.payment_amount
     OR NEW.payment_date IS DISTINCT FROM OLD.payment_date
     OR NEW.external_reference IS DISTINCT FROM OLD.external_reference
     OR NEW.validation_status IS DISTINCT FROM OLD.validation_status
     OR NEW.duplicate_fingerprint IS DISTINCT FROM OLD.duplicate_fingerprint
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Original import evidence on payment_import_rows cannot be modified.'
      USING ERRCODE = '55000';
  END IF;

  IF OLD.payment_id IS NOT NULL AND NEW.payment_id IS DISTINCT FROM OLD.payment_id THEN
    RAISE EXCEPTION 'payment_import_rows.payment_id cannot be changed once linked.'
      USING ERRCODE = '55000';
  END IF;

  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_payment_import_rows_guard ON payment_import_rows;
CREATE TRIGGER trg_payment_import_rows_guard
  BEFORE UPDATE OR DELETE ON payment_import_rows
  FOR EACH ROW EXECUTE FUNCTION guard_payment_import_row_mutation();

-- =============================================================================
-- 5. ADDITIVE EXTENSION ON fee_payments (Link to import_batch_id & batch_import)
-- =============================================================================

ALTER TABLE fee_payments
  ADD COLUMN IF NOT EXISTS import_batch_id UUID REFERENCES payment_import_batches(id) ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS idx_fee_payments_import_batch
  ON fee_payments (import_batch_id)
  WHERE import_batch_id IS NOT NULL;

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
    WHERE con.conrelid = 'fee_payments'::regclass
      AND con.contype = 'c'
      AND att.attname = 'payment_source'
  LOOP
    EXECUTE format('ALTER TABLE fee_payments DROP CONSTRAINT %I', v_conname);
  END LOOP;

  ALTER TABLE fee_payments
    ADD CONSTRAINT fee_payments_payment_source_check
    CHECK (payment_source IN ('legacy_single', 'direct_multi', 'wallet_topup', 'batch_import'));
END $$;

CREATE OR REPLACE FUNCTION guard_fee_payment_import_batch_link()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.import_batch_id IS DISTINCT FROM OLD.import_batch_id THEN
    RAISE EXCEPTION 'fee_payments.import_batch_id cannot be modified after creation.'
      USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_fee_payments_import_batch_guard ON fee_payments;
CREATE TRIGGER trg_fee_payments_import_batch_guard
  BEFORE UPDATE ON fee_payments
  FOR EACH ROW EXECUTE FUNCTION guard_fee_payment_import_batch_link();
