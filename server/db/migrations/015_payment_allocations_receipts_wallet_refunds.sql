-- Module 12 / Stage 6C (Part 2): Database Foundation for Multi-Invoice Payment Allocations,
-- Category-Wise Allocations, Dual Receipts, Student Credit Wallets, Refunds & Reversals.
--
-- Forward-only migration: preserves migrations 001-014 and all historical financial records untouched.
--
-- Key guarantees:
--   - NO dropped tables, NO dropped columns, NO deleted or fabricated historical rows.
--   - NO import_batch_id (deferred to migration 016).
--   - NO automatic posting of historical invoices/payments/waivers into the new GL (legacy cutover deferred).
--   - Distinguishes legacy_unposted vs gl_posted vs verified_legacy accounting treatment cleanly.
--   - Reuses existing finance_approval_requests (014) — NO duplicate approval system.
--   - Reuses existing prevent_append_only_gl_mutation() trigger function (014) where appropriate.
--   - Enforces single-student ownership, immutability, idempotency, and reversal lineage at DB level.
--
-- IMPORTANT: Do NOT execute against production without a verified backup and staging dry run.

-- =============================================================================
-- 1. ADDITIVE ACCOUNTING LINKAGE ON student_fee_invoices
--    Distinguishes historical/un-journaled invoices from GL-recognized invoices
--    without fabricating any historical journal references.
-- =============================================================================

ALTER TABLE student_fee_invoices
  ADD COLUMN IF NOT EXISTS accounting_status TEXT NOT NULL DEFAULT 'legacy_unposted',
  ADD COLUMN IF NOT EXISTS recognition_journal_entry_id UUID REFERENCES journal_entries(id) ON DELETE RESTRICT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'student_fee_invoices_accounting_status_check'
      AND conrelid = 'student_fee_invoices'::regclass
  ) THEN
    ALTER TABLE student_fee_invoices
      ADD CONSTRAINT student_fee_invoices_accounting_status_check
      CHECK (accounting_status IN ('legacy_unposted', 'gl_posted', 'verified_legacy'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'invoice_gl_posted_requires_journal'
      AND conrelid = 'student_fee_invoices'::regclass
  ) THEN
    ALTER TABLE student_fee_invoices
      ADD CONSTRAINT invoice_gl_posted_requires_journal
      CHECK (accounting_status <> 'gl_posted' OR recognition_journal_entry_id IS NOT NULL);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_fee_invoices_accounting_status
  ON student_fee_invoices (accounting_status);
CREATE INDEX IF NOT EXISTS idx_fee_invoices_recognition_je
  ON student_fee_invoices (recognition_journal_entry_id)
  WHERE recognition_journal_entry_id IS NOT NULL;

CREATE OR REPLACE FUNCTION guard_invoice_accounting_link()
RETURNS TRIGGER AS $$
BEGIN
  IF OLD.recognition_journal_entry_id IS NOT NULL
     AND NEW.recognition_journal_entry_id IS DISTINCT FROM OLD.recognition_journal_entry_id THEN
    RAISE EXCEPTION 'Invoice recognition_journal_entry_id cannot be changed once linked.'
      USING ERRCODE = '55000';
  END IF;

  IF OLD.accounting_status = 'gl_posted' AND NEW.accounting_status <> 'gl_posted' THEN
    RAISE EXCEPTION 'Invoice accounting_status cannot be downgraded from gl_posted.'
      USING ERRCODE = '55000';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_fee_invoices_accounting_guard ON student_fee_invoices;
CREATE TRIGGER trg_fee_invoices_accounting_guard
  BEFORE UPDATE ON student_fee_invoices
  FOR EACH ROW EXECUTE FUNCTION guard_invoice_accounting_link();

-- =============================================================================
-- 2. EXTEND fee_payments (Backward-compatible; preserves legacy rows untouched)
--    NOTE: server/routes/reports.routes.ts must use LEFT JOIN student_fee_invoices
--    whenever reading fee_payments now that invoice_id is nullable.
-- =============================================================================

ALTER TABLE fee_payments
  ALTER COLUMN invoice_id DROP NOT NULL;

ALTER TABLE fee_payments
  ADD COLUMN IF NOT EXISTS financial_account_id UUID REFERENCES financial_accounts(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS unallocated_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS credited_to_wallet_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS refunded_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS payment_source TEXT NOT NULL DEFAULT 'legacy_single',
  ADD COLUMN IF NOT EXISTS payer_name TEXT,
  ADD COLUMN IF NOT EXISTS payer_relation TEXT,
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT,
  ADD COLUMN IF NOT EXISTS journal_entry_id UUID REFERENCES journal_entries(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS accounting_status TEXT NOT NULL DEFAULT 'legacy_unposted',
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- Drop existing inline status CHECK constraint safely and replace with expanded status semantics.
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
      AND att.attname = 'status'
      AND con.conname <> 'fee_payments_status_check'
  LOOP
    EXECUTE format('ALTER TABLE fee_payments DROP CONSTRAINT %I', v_conname);
  END LOOP;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'fee_payments_status_check'
      AND conrelid = 'fee_payments'::regclass
  ) THEN
    ALTER TABLE fee_payments
      ADD CONSTRAINT fee_payments_status_check
      CHECK (status IN ('completed', 'partially_refunded', 'refunded', 'reversed'));
  ELSE
    ALTER TABLE fee_payments DROP CONSTRAINT fee_payments_status_check;
    ALTER TABLE fee_payments
      ADD CONSTRAINT fee_payments_status_check
      CHECK (status IN ('completed', 'partially_refunded', 'refunded', 'reversed'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'fee_payments_payment_source_check'
      AND conrelid = 'fee_payments'::regclass
  ) THEN
    ALTER TABLE fee_payments
      ADD CONSTRAINT fee_payments_payment_source_check
      CHECK (payment_source IN ('legacy_single', 'direct_multi', 'wallet_topup'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'fee_payments_accounting_status_check'
      AND conrelid = 'fee_payments'::regclass
  ) THEN
    ALTER TABLE fee_payments
      ADD CONSTRAINT fee_payments_accounting_status_check
      CHECK (accounting_status IN ('legacy_unposted', 'gl_posted', 'verified_legacy'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'fee_payments_buckets_nonneg_bounded'
      AND conrelid = 'fee_payments'::regclass
  ) THEN
    ALTER TABLE fee_payments
      ADD CONSTRAINT fee_payments_buckets_nonneg_bounded
      CHECK (
        unallocated_amount >= 0 AND unallocated_amount <= amount
        AND credited_to_wallet_amount >= 0 AND credited_to_wallet_amount <= amount
        AND refunded_amount >= 0 AND refunded_amount <= amount
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'fee_payments_gl_posted_requires_account_and_je'
      AND conrelid = 'fee_payments'::regclass
  ) THEN
    ALTER TABLE fee_payments
      ADD CONSTRAINT fee_payments_gl_posted_requires_account_and_je
      CHECK (
        accounting_status <> 'gl_posted'
        OR (financial_account_id IS NOT NULL AND journal_entry_id IS NOT NULL)
      );
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_fee_payments_idempotency_key
  ON fee_payments (idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_fee_payments_student
  ON fee_payments (student_id, payment_date DESC);
CREATE INDEX IF NOT EXISTS idx_fee_payments_financial_account
  ON fee_payments (financial_account_id)
  WHERE financial_account_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_fee_payments_journal
  ON fee_payments (journal_entry_id)
  WHERE journal_entry_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_fee_payments_accounting_status
  ON fee_payments (accounting_status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_fee_payments_ref_unique
  ON fee_payments (financial_account_id, LOWER(reference_number))
  WHERE financial_account_id IS NOT NULL
    AND reference_number IS NOT NULL
    AND btrim(reference_number) <> ''
    AND status <> 'reversed';

CREATE OR REPLACE FUNCTION guard_fee_payment_mutation()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'fee_payments records are financial history and cannot be deleted.'
      USING ERRCODE = '55000';
  END IF;

  IF NEW.receipt_number IS DISTINCT FROM OLD.receipt_number
     OR NEW.invoice_id IS DISTINCT FROM OLD.invoice_id
     OR NEW.student_id IS DISTINCT FROM OLD.student_id
     OR NEW.amount IS DISTINCT FROM OLD.amount
     OR NEW.payment_method IS DISTINCT FROM OLD.payment_method
     OR NEW.payment_date IS DISTINCT FROM OLD.payment_date
     OR NEW.financial_account_id IS DISTINCT FROM OLD.financial_account_id
     OR NEW.payment_source IS DISTINCT FROM OLD.payment_source
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Core identity fields of fee_payments cannot be modified after creation.'
      USING ERRCODE = '55000';
  END IF;

  IF OLD.journal_entry_id IS NOT NULL AND NEW.journal_entry_id IS DISTINCT FROM OLD.journal_entry_id THEN
    RAISE EXCEPTION 'fee_payments.journal_entry_id cannot be changed once linked.'
      USING ERRCODE = '55000';
  END IF;

  IF OLD.accounting_status = 'gl_posted' AND NEW.accounting_status <> 'gl_posted' THEN
    RAISE EXCEPTION 'fee_payments.accounting_status cannot be downgraded from gl_posted.'
      USING ERRCODE = '55000';
  END IF;

  IF OLD.status = 'reversed' AND NEW.status <> 'reversed' THEN
    RAISE EXCEPTION 'A reversed payment cannot be reverted to status %.', NEW.status
      USING ERRCODE = '55000';
  END IF;

  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_fee_payments_guard ON fee_payments;
CREATE TRIGGER trg_fee_payments_guard
  BEFORE UPDATE OR DELETE ON fee_payments
  FOR EACH ROW EXECUTE FUNCTION guard_fee_payment_mutation();

-- =============================================================================
-- 3. PAYMENT ALLOCATION HEADERS (payment_allocations)
--    Supports allocating one payment (or wallet application) across multiple
--    invoices belonging strictly to the SAME student.
-- =============================================================================

CREATE TABLE IF NOT EXISTS payment_allocations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id UUID REFERENCES fee_payments(id) ON DELETE RESTRICT,
  student_id UUID NOT NULL REFERENCES students(id) ON DELETE RESTRICT,
  source_type TEXT NOT NULL DEFAULT 'payment' CHECK (source_type IN ('payment', 'wallet')),
  total_allocated_amount NUMERIC(14, 2) NOT NULL CHECK (total_allocated_amount > 0),
  allocation_date DATE NOT NULL DEFAULT CURRENT_DATE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'reversed')),
  journal_entry_id UUID REFERENCES journal_entries(id) ON DELETE RESTRICT,
  reversal_journal_entry_id UUID REFERENCES journal_entries(id) ON DELETE RESTRICT,
  reversal_approval_request_id UUID REFERENCES finance_approval_requests(id) ON DELETE RESTRICT,
  idempotency_key TEXT,
  reversal_reason TEXT,
  reversed_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  reversed_at TIMESTAMPTZ,
  created_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT payment_alloc_source_payment_check CHECK (
    (source_type = 'payment' AND payment_id IS NOT NULL)
    OR (source_type = 'wallet' AND payment_id IS NULL)
  ),
  CONSTRAINT payment_alloc_reversal_metadata CHECK (
    status <> 'reversed'
    OR (
      reversed_at IS NOT NULL
      AND reversed_by IS NOT NULL
      AND reversal_reason IS NOT NULL
      AND char_length(btrim(reversal_reason)) >= 3
    )
  ),
  CONSTRAINT payment_alloc_distinct_reversal_je CHECK (
    reversal_journal_entry_id IS NULL
    OR journal_entry_id IS NULL
    OR reversal_journal_entry_id <> journal_entry_id
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_allocations_idempotency
  ON payment_allocations (idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_allocations_reversal_je
  ON payment_allocations (reversal_journal_entry_id)
  WHERE reversal_journal_entry_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_payment_allocations_payment
  ON payment_allocations (payment_id, created_at DESC)
  WHERE payment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_payment_allocations_student
  ON payment_allocations (student_id, allocation_date DESC);
CREATE INDEX IF NOT EXISTS idx_payment_allocations_status
  ON payment_allocations (status, allocation_date DESC);

CREATE OR REPLACE FUNCTION guard_payment_allocation_integrity()
RETURNS TRIGGER AS $$
DECLARE
  v_pay_student UUID;
  v_pay_status TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'payment_allocations records are financial history and cannot be deleted.'
      USING ERRCODE = '55000';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.payment_id IS NOT NULL THEN
      SELECT student_id, status
      INTO v_pay_student, v_pay_status
      FROM fee_payments
      WHERE id = NEW.payment_id;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Referenced payment % does not exist.', NEW.payment_id
          USING ERRCODE = '23503';
      END IF;

      IF v_pay_student <> NEW.student_id THEN
        RAISE EXCEPTION 'Cross-student allocation forbidden: payment belongs to student %, allocation targets %.',
          v_pay_student, NEW.student_id
          USING ERRCODE = '23514';
      END IF;

      IF v_pay_status = 'reversed' THEN
        RAISE EXCEPTION 'Cannot allocate funds from a reversed payment.'
          USING ERRCODE = '55000';
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE rules: lock core immutable fields; allow only active -> reversed transition once.
  IF NEW.payment_id IS DISTINCT FROM OLD.payment_id
     OR NEW.student_id IS DISTINCT FROM OLD.student_id
     OR NEW.source_type IS DISTINCT FROM OLD.source_type
     OR NEW.total_allocated_amount IS DISTINCT FROM OLD.total_allocated_amount
     OR NEW.allocation_date IS DISTINCT FROM OLD.allocation_date
     OR NEW.journal_entry_id IS DISTINCT FROM OLD.journal_entry_id
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Submitted payment_allocations fields are immutable after creation.'
      USING ERRCODE = '55000';
  END IF;

  IF OLD.status = 'reversed' THEN
    RAISE EXCEPTION 'Reversed payment allocation cannot be modified.'
      USING ERRCODE = '55000';
  END IF;

  IF NEW.status <> 'reversed' THEN
    RAISE EXCEPTION 'Only transition from active to reversed is permitted on payment_allocations.'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_payment_allocations_guard ON payment_allocations;
CREATE TRIGGER trg_payment_allocations_guard
  BEFORE INSERT OR UPDATE OR DELETE ON payment_allocations
  FOR EACH ROW EXECUTE FUNCTION guard_payment_allocation_integrity();

-- =============================================================================
-- 4. CATEGORY-WISE ALLOCATION LINES (payment_allocation_items)
--    NOTE: Aggregate remaining item balance (item.amount - active allocations)
--    MUST be enforced transactionally under FOR UPDATE locks in the service layer.
-- =============================================================================

CREATE TABLE IF NOT EXISTS payment_allocation_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  allocation_id UUID NOT NULL REFERENCES payment_allocations(id) ON DELETE RESTRICT,
  invoice_id UUID NOT NULL REFERENCES student_fee_invoices(id) ON DELETE RESTRICT,
  invoice_item_id UUID NOT NULL REFERENCES student_fee_invoice_items(id) ON DELETE RESTRICT,
  fee_category_id UUID REFERENCES fee_categories(id) ON DELETE RESTRICT,
  allocated_amount NUMERIC(14, 2) NOT NULL CHECK (allocated_amount > 0),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'reversed')),
  reversal_reason TEXT,
  reversed_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  reversed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT alloc_item_reversal_metadata CHECK (
    status <> 'reversed'
    OR (
      reversed_at IS NOT NULL
      AND reversed_by IS NOT NULL
      AND reversal_reason IS NOT NULL
      AND char_length(btrim(reversal_reason)) >= 3
    )
  )
);

-- Prevent duplicate active allocation line against the same invoice item within one allocation event.
CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_alloc_items_unique_active
  ON payment_allocation_items (allocation_id, invoice_item_id)
  WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_payment_alloc_items_invoice
  ON payment_allocation_items (invoice_id, status);
CREATE INDEX IF NOT EXISTS idx_payment_alloc_items_invoice_item
  ON payment_allocation_items (invoice_item_id, status);
CREATE INDEX IF NOT EXISTS idx_payment_alloc_items_category
  ON payment_allocation_items (fee_category_id)
  WHERE fee_category_id IS NOT NULL;

CREATE OR REPLACE FUNCTION guard_payment_allocation_item_integrity()
RETURNS TRIGGER AS $$
DECLARE
  v_alloc_student UUID;
  v_alloc_status TEXT;
  v_inv_student UUID;
  v_inv_status TEXT;
  v_item_invoice UUID;
  v_item_amount NUMERIC(12, 2);
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'payment_allocation_items records are financial history and cannot be deleted.'
      USING ERRCODE = '55000';
  END IF;

  IF TG_OP = 'INSERT' THEN
    SELECT student_id, status
    INTO v_alloc_student, v_alloc_status
    FROM payment_allocations
    WHERE id = NEW.allocation_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Parent payment allocation % does not exist.', NEW.allocation_id
        USING ERRCODE = '23503';
    END IF;

    IF v_alloc_status <> 'active' THEN
      RAISE EXCEPTION 'Cannot add items to a non-active payment allocation.'
        USING ERRCODE = '55000';
    END IF;

    SELECT invoice_id, amount
    INTO v_item_invoice, v_item_amount
    FROM student_fee_invoice_items
    WHERE id = NEW.invoice_item_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Invoice item % does not exist.', NEW.invoice_item_id
        USING ERRCODE = '23503';
    END IF;

    IF v_item_invoice <> NEW.invoice_id THEN
      RAISE EXCEPTION 'Invoice item % does not belong to invoice %.', NEW.invoice_item_id, NEW.invoice_id
        USING ERRCODE = '23514';
    END IF;

    SELECT student_id, status
    INTO v_inv_student, v_inv_status
    FROM student_fee_invoices
    WHERE id = NEW.invoice_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Invoice % does not exist.', NEW.invoice_id
        USING ERRCODE = '23503';
    END IF;

    IF v_inv_student <> v_alloc_student THEN
      RAISE EXCEPTION 'Cross-student allocation item forbidden: allocation student % <> invoice student %.',
        v_alloc_student, v_inv_student
        USING ERRCODE = '23514';
    END IF;

    IF v_inv_status = 'cancelled' THEN
      RAISE EXCEPTION 'Cannot allocate payment to a cancelled invoice.'
        USING ERRCODE = '55000';
    END IF;

    IF NEW.allocated_amount > v_item_amount THEN
      RAISE EXCEPTION 'Allocated amount (%) exceeds invoice item amount (%).',
        NEW.allocated_amount, v_item_amount
        USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

  IF NEW.allocation_id IS DISTINCT FROM OLD.allocation_id
     OR NEW.invoice_id IS DISTINCT FROM OLD.invoice_id
     OR NEW.invoice_item_id IS DISTINCT FROM OLD.invoice_item_id
     OR NEW.fee_category_id IS DISTINCT FROM OLD.fee_category_id
     OR NEW.allocated_amount IS DISTINCT FROM OLD.allocated_amount
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Submitted payment_allocation_items fields are immutable after creation.'
      USING ERRCODE = '55000';
  END IF;

  IF OLD.status = 'reversed' THEN
    RAISE EXCEPTION 'Reversed payment allocation item cannot be modified.'
      USING ERRCODE = '55000';
  END IF;

  IF NEW.status <> 'reversed' THEN
    RAISE EXCEPTION 'Only transition from active to reversed is permitted on payment_allocation_items.'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_payment_alloc_items_guard ON payment_allocation_items;
CREATE TRIGGER trg_payment_alloc_items_guard
  BEFORE INSERT OR UPDATE OR DELETE ON payment_allocation_items
  FOR EACH ROW EXECUTE FUNCTION guard_payment_allocation_item_integrity();

-- Read-only helper view for derived item-level allocation totals (never stores redundant mutable balance).
CREATE OR REPLACE VIEW v_invoice_item_allocation_totals AS
SELECT
  ii.id AS invoice_item_id,
  ii.invoice_id,
  ii.category_id AS fee_category_id,
  ii.amount::NUMERIC(14, 2) AS billed_amount,
  COALESCE(SUM(pai.allocated_amount) FILTER (WHERE pai.status = 'active'), 0)::NUMERIC(14, 2) AS active_allocated_amount,
  (ii.amount - COALESCE(SUM(pai.allocated_amount) FILTER (WHERE pai.status = 'active'), 0))::NUMERIC(14, 2) AS unallocated_item_amount
FROM student_fee_invoice_items ii
LEFT JOIN payment_allocation_items pai
  ON pai.invoice_item_id = ii.id
GROUP BY ii.id, ii.invoice_id, ii.category_id, ii.amount;

-- =============================================================================
-- 5. DUAL RECEIPTS (receipts) & APPEND-ONLY PRINT AUDIT LOG (receipt_print_logs)
--    Separate distinct records & independent sequences per newly confirmed payment:
--      1. student_guardian   (e.g. finance_sequences key 'RCP-SG:YYYY')
--      2. institutional_office (e.g. finance_sequences key 'RCP-IO:YYYY')
--    Historical fee_payments.receipt_number records remain untouched.
-- =============================================================================

CREATE TABLE IF NOT EXISTS receipts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id UUID NOT NULL REFERENCES fee_payments(id) ON DELETE RESTRICT,
  receipt_type TEXT NOT NULL CHECK (receipt_type IN ('student_guardian', 'institutional_office')),
  receipt_number TEXT NOT NULL UNIQUE,
  snapshot_json JSONB NOT NULL CHECK (jsonb_typeof(snapshot_json) = 'object'),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'voided')),
  void_reason TEXT,
  voided_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  voided_at TIMESTAMPTZ,
  idempotency_key TEXT,
  created_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT receipt_void_metadata CHECK (
    status <> 'voided'
    OR (
      voided_at IS NOT NULL
      AND voided_by IS NOT NULL
      AND void_reason IS NOT NULL
      AND char_length(btrim(void_reason)) >= 3
    )
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_receipts_active_payment_type
  ON receipts (payment_id, receipt_type)
  WHERE status = 'active';
CREATE UNIQUE INDEX IF NOT EXISTS idx_receipts_idempotency_key
  ON receipts (idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_receipts_payment
  ON receipts (payment_id, created_at DESC);

CREATE OR REPLACE FUNCTION guard_receipt_mutation()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'receipts records are immutable audit history and cannot be deleted.'
      USING ERRCODE = '55000';
  END IF;

  IF NEW.payment_id IS DISTINCT FROM OLD.payment_id
     OR NEW.receipt_type IS DISTINCT FROM OLD.receipt_type
     OR NEW.receipt_number IS DISTINCT FROM OLD.receipt_number
     OR NEW.snapshot_json IS DISTINCT FROM OLD.snapshot_json
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Receipt snapshot and identity fields are immutable after issuance.'
      USING ERRCODE = '55000';
  END IF;

  IF OLD.status = 'voided' THEN
    RAISE EXCEPTION 'Voided receipt cannot be modified.'
      USING ERRCODE = '55000';
  END IF;

  IF NEW.status <> 'voided' THEN
    RAISE EXCEPTION 'Only transition from active to voided is permitted on receipts.'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_receipts_guard ON receipts;
CREATE TRIGGER trg_receipts_guard
  BEFORE UPDATE OR DELETE ON receipts
  FOR EACH ROW EXECUTE FUNCTION guard_receipt_mutation();

CREATE TABLE IF NOT EXISTS receipt_print_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_id UUID NOT NULL REFERENCES receipts(id) ON DELETE RESTRICT,
  printed_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  printed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  print_type TEXT NOT NULL CHECK (print_type IN ('original', 'reprint')),
  copy_number INTEGER NOT NULL CHECK (copy_number > 0),
  reprint_reason TEXT,
  CONSTRAINT receipt_print_reprint_reason CHECK (
    print_type <> 'reprint'
    OR (reprint_reason IS NOT NULL AND char_length(btrim(reprint_reason)) >= 3)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_receipt_print_logs_copy_unique
  ON receipt_print_logs (receipt_id, copy_number);
CREATE INDEX IF NOT EXISTS idx_receipt_print_logs_receipt
  ON receipt_print_logs (receipt_id, printed_at DESC);

DROP TRIGGER IF EXISTS trg_receipt_print_logs_immutable ON receipt_print_logs;
CREATE TRIGGER trg_receipt_print_logs_immutable
  BEFORE UPDATE OR DELETE ON receipt_print_logs
  FOR EACH ROW EXECUTE FUNCTION prevent_append_only_gl_mutation();

-- =============================================================================
-- 6. STUDENT CREDIT WALLETS (NO mutable balance column — derived strictly from tx log)
-- =============================================================================

CREATE TABLE IF NOT EXISTS student_credit_wallets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id UUID NOT NULL UNIQUE REFERENCES students(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'frozen', 'closed')),
  frozen_reason TEXT,
  frozen_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  frozen_at TIMESTAMPTZ,
  unfrozen_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  unfrozen_at TIMESTAMPTZ,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT wallet_frozen_metadata CHECK (
    status <> 'frozen'
    OR (
      frozen_reason IS NOT NULL
      AND char_length(btrim(frozen_reason)) >= 3
      AND frozen_by IS NOT NULL
      AND frozen_at IS NOT NULL
    )
  )
);

CREATE INDEX IF NOT EXISTS idx_student_credit_wallets_status
  ON student_credit_wallets (status);

CREATE OR REPLACE FUNCTION guard_student_credit_wallet_mutation()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'student_credit_wallets records cannot be deleted; freeze or close instead.'
      USING ERRCODE = '55000';
  END IF;

  IF NEW.student_id IS DISTINCT FROM OLD.student_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Wallet student_id and created_at are immutable.'
      USING ERRCODE = '55000';
  END IF;

  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_student_credit_wallets_guard ON student_credit_wallets;
CREATE TRIGGER trg_student_credit_wallets_guard
  BEFORE UPDATE OR DELETE ON student_credit_wallets
  FOR EACH ROW EXECUTE FUNCTION guard_student_credit_wallet_mutation();

-- =============================================================================
-- 7. APPEND-ONLY CREDIT WALLET TRANSACTIONS (credit_wallet_transactions)
--    NOTE: Non-negative aggregate balance & concurrent spend protection MUST be
--    enforced transactionally in application logic using row/advisory locks.
-- =============================================================================

CREATE TABLE IF NOT EXISTS credit_wallet_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  wallet_id UUID NOT NULL REFERENCES student_credit_wallets(id) ON DELETE RESTRICT,
  student_id UUID NOT NULL REFERENCES students(id) ON DELETE RESTRICT,
  transaction_type TEXT NOT NULL CHECK (
    transaction_type IN (
      'overpayment_credit',
      'manual_credit',
      'manual_debit',
      'invoice_application',
      'refund',
      'reversal'
    )
  ),
  direction TEXT NOT NULL CHECK (direction IN ('credit', 'debit')),
  amount NUMERIC(14, 2) NOT NULL,
  related_payment_id UUID REFERENCES fee_payments(id) ON DELETE RESTRICT,
  related_invoice_id UUID REFERENCES student_fee_invoices(id) ON DELETE RESTRICT,
  original_transaction_id UUID REFERENCES credit_wallet_transactions(id) ON DELETE RESTRICT,
  journal_entry_id UUID NOT NULL REFERENCES journal_entries(id) ON DELETE RESTRICT,
  approval_request_id UUID REFERENCES finance_approval_requests(id) ON DELETE RESTRICT,
  idempotency_key TEXT,
  reason TEXT NOT NULL CHECK (char_length(btrim(reason)) >= 3),
  created_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT wallet_tx_signed_amount CHECK (
    (direction = 'credit' AND amount > 0)
    OR (direction = 'debit' AND amount < 0)
  ),
  CONSTRAINT wallet_tx_type_direction CHECK (
    (transaction_type IN ('overpayment_credit', 'manual_credit') AND direction = 'credit')
    OR (transaction_type IN ('manual_debit', 'invoice_application', 'refund') AND direction = 'debit')
    OR transaction_type = 'reversal'
  ),
  CONSTRAINT wallet_tx_no_self_reversal CHECK (
    original_transaction_id IS NULL OR original_transaction_id <> id
  ),
  CONSTRAINT wallet_tx_reversal_requires_original CHECK (
    transaction_type <> 'reversal' OR original_transaction_id IS NOT NULL
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_wallet_tx_idempotency
  ON credit_wallet_transactions (idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_wallet_tx_single_reversal
  ON credit_wallet_transactions (original_transaction_id)
  WHERE transaction_type = 'reversal' AND original_transaction_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_wallet_tx_wallet_created
  ON credit_wallet_transactions (wallet_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_wallet_tx_student_created
  ON credit_wallet_transactions (student_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_wallet_tx_journal
  ON credit_wallet_transactions (journal_entry_id);

CREATE OR REPLACE FUNCTION guard_wallet_tx_insert()
RETURNS TRIGGER AS $$
DECLARE
  v_wallet_student UUID;
  v_orig RECORD;
  v_rel_student UUID;
BEGIN
  SELECT student_id INTO v_wallet_student
  FROM student_credit_wallets
  WHERE id = NEW.wallet_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student credit wallet % does not exist.', NEW.wallet_id
      USING ERRCODE = '23503';
  END IF;

  IF v_wallet_student <> NEW.student_id THEN
    RAISE EXCEPTION 'Wallet transaction student mismatch: wallet belongs to %, tx targets %.',
      v_wallet_student, NEW.student_id
      USING ERRCODE = '23514';
  END IF;

  IF NEW.related_payment_id IS NOT NULL THEN
    SELECT student_id INTO v_rel_student FROM fee_payments WHERE id = NEW.related_payment_id;
    IF NOT FOUND OR v_rel_student <> NEW.student_id THEN
      RAISE EXCEPTION 'Related payment does not belong to wallet student %.', NEW.student_id
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF NEW.related_invoice_id IS NOT NULL THEN
    SELECT student_id INTO v_rel_student FROM student_fee_invoices WHERE id = NEW.related_invoice_id;
    IF NOT FOUND OR v_rel_student <> NEW.student_id THEN
      RAISE EXCEPTION 'Related invoice does not belong to wallet student %.', NEW.student_id
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF NEW.original_transaction_id IS NOT NULL THEN
    SELECT wallet_id, direction, amount, transaction_type
    INTO v_orig
    FROM credit_wallet_transactions
    WHERE id = NEW.original_transaction_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Original wallet transaction % does not exist.', NEW.original_transaction_id
        USING ERRCODE = '23503';
    END IF;

    IF v_orig.wallet_id <> NEW.wallet_id THEN
      RAISE EXCEPTION 'Reversal must belong to the same wallet as the original transaction.'
        USING ERRCODE = '23514';
    END IF;

    IF NEW.transaction_type = 'reversal' THEN
      IF v_orig.transaction_type = 'reversal' THEN
        RAISE EXCEPTION 'A wallet reversal transaction cannot itself be reversed.'
          USING ERRCODE = '55000';
      END IF;
      IF v_orig.direction = NEW.direction OR (v_orig.amount + NEW.amount) <> 0 THEN
        RAISE EXCEPTION 'Wallet reversal must carry the exact opposite signed amount of the original transaction.'
          USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_wallet_tx_insert_guard ON credit_wallet_transactions;
CREATE TRIGGER trg_wallet_tx_insert_guard
  BEFORE INSERT ON credit_wallet_transactions
  FOR EACH ROW EXECUTE FUNCTION guard_wallet_tx_insert();

DROP TRIGGER IF EXISTS trg_wallet_tx_immutable ON credit_wallet_transactions;
CREATE TRIGGER trg_wallet_tx_immutable
  BEFORE UPDATE OR DELETE ON credit_wallet_transactions
  FOR EACH ROW EXECUTE FUNCTION prevent_append_only_gl_mutation();

-- Read-only authoritative wallet balance view (derived strictly from signed transaction sum).
CREATE OR REPLACE VIEW v_student_credit_wallet_balances AS
SELECT
  w.id AS wallet_id,
  w.student_id,
  w.status,
  COALESCE(SUM(t.amount), 0)::NUMERIC(14, 2) AS current_balance
FROM student_credit_wallets w
LEFT JOIN credit_wallet_transactions t
  ON t.wallet_id = w.id
GROUP BY w.id, w.student_id, w.status;

-- =============================================================================
-- 8. FINANCE REFUNDS (finance_refunds)
--    Reuses finance_approval_requests (014) for strict maker/checker approval.
--    Tracks exact source lineage (unallocated_payment / payment_allocation / wallet_credit)
--    so accounting reverses the exact original liability/sub-ledger rather than a blind debit.
-- =============================================================================

CREATE TABLE IF NOT EXISTS finance_refunds (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  refund_number TEXT NOT NULL UNIQUE,
  payment_id UUID REFERENCES fee_payments(id) ON DELETE RESTRICT,
  student_id UUID NOT NULL REFERENCES students(id) ON DELETE RESTRICT,
  refund_amount NUMERIC(14, 2) NOT NULL CHECK (refund_amount > 0),
  refund_reason TEXT NOT NULL CHECK (char_length(btrim(refund_reason)) >= 3),
  refund_status TEXT NOT NULL DEFAULT 'pending_approval' CHECK (
    refund_status IN ('pending_approval', 'approved', 'paid', 'rejected', 'cancelled')
  ),
  payout_financial_account_id UUID REFERENCES financial_accounts(id) ON DELETE RESTRICT,
  approval_request_id UUID NOT NULL UNIQUE REFERENCES finance_approval_requests(id) ON DELETE RESTRICT,
  journal_entry_id UUID REFERENCES journal_entries(id) ON DELETE RESTRICT,
  payout_journal_entry_id UUID REFERENCES journal_entries(id) ON DELETE RESTRICT,
  source_type TEXT NOT NULL CHECK (
    source_type IN ('unallocated_payment', 'payment_allocation', 'wallet_credit')
  ),
  source_reference_id UUID NOT NULL,
  requested_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  paid_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  idempotency_key TEXT,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  approved_at TIMESTAMPTZ,
  paid_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT refund_no_self_approval CHECK (approved_by IS NULL OR approved_by <> requested_by),
  CONSTRAINT refund_payment_source_check CHECK (
    source_type = 'wallet_credit' OR payment_id IS NOT NULL
  ),
  CONSTRAINT refund_approved_metadata CHECK (
    refund_status NOT IN ('approved', 'paid')
    OR (approved_by IS NOT NULL AND approved_at IS NOT NULL)
  ),
  CONSTRAINT refund_paid_metadata CHECK (
    refund_status <> 'paid'
    OR (
      paid_by IS NOT NULL
      AND paid_at IS NOT NULL
      AND payout_financial_account_id IS NOT NULL
      AND payout_journal_entry_id IS NOT NULL
    )
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_finance_refunds_idempotency
  ON finance_refunds (idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_finance_refunds_student
  ON finance_refunds (student_id, requested_at DESC);
CREATE INDEX IF NOT EXISTS idx_finance_refunds_payment
  ON finance_refunds (payment_id)
  WHERE payment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_finance_refunds_status
  ON finance_refunds (refund_status, requested_at DESC);
CREATE INDEX IF NOT EXISTS idx_finance_refunds_source
  ON finance_refunds (source_type, source_reference_id);

CREATE OR REPLACE FUNCTION guard_finance_refund_integrity()
RETURNS TRIGGER AS $$
DECLARE
  v_src_student UUID;
  v_pay_student UUID;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'finance_refunds records are financial history and cannot be deleted.'
      USING ERRCODE = '55000';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.payment_id IS NOT NULL THEN
      SELECT student_id INTO v_pay_student FROM fee_payments WHERE id = NEW.payment_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Referenced payment % does not exist.', NEW.payment_id
          USING ERRCODE = '23503';
      END IF;
      IF v_pay_student <> NEW.student_id THEN
        RAISE EXCEPTION 'Cross-student refund forbidden: payment belongs to %, refund targets %.',
          v_pay_student, NEW.student_id
          USING ERRCODE = '23514';
      END IF;
    END IF;

    -- Verify source_reference_id actually exists and belongs to the same student.
    IF NEW.source_type = 'unallocated_payment' THEN
      SELECT student_id INTO v_src_student FROM fee_payments WHERE id = NEW.source_reference_id;
      IF NOT FOUND OR v_src_student <> NEW.student_id THEN
        RAISE EXCEPTION 'Refund source unallocated_payment % does not match student %.',
          NEW.source_reference_id, NEW.student_id
          USING ERRCODE = '23514';
      END IF;
    ELSIF NEW.source_type = 'payment_allocation' THEN
      SELECT student_id INTO v_src_student FROM payment_allocations WHERE id = NEW.source_reference_id;
      IF NOT FOUND OR v_src_student <> NEW.student_id THEN
        RAISE EXCEPTION 'Refund source payment_allocation % does not match student %.',
          NEW.source_reference_id, NEW.student_id
          USING ERRCODE = '23514';
      END IF;
    ELSIF NEW.source_type = 'wallet_credit' THEN
      SELECT student_id INTO v_src_student FROM credit_wallet_transactions WHERE id = NEW.source_reference_id;
      IF NOT FOUND OR v_src_student <> NEW.student_id THEN
        RAISE EXCEPTION 'Refund source wallet_credit % does not match student %.',
          NEW.source_reference_id, NEW.student_id
          USING ERRCODE = '23514';
      END IF;
    END IF;

    RETURN NEW;
  END IF;

  -- UPDATE rules: lock submitted business fields; enforce valid lifecycle transitions & maker/checker.
  IF NEW.refund_number IS DISTINCT FROM OLD.refund_number
     OR NEW.payment_id IS DISTINCT FROM OLD.payment_id
     OR NEW.student_id IS DISTINCT FROM OLD.student_id
     OR NEW.refund_amount IS DISTINCT FROM OLD.refund_amount
     OR NEW.refund_reason IS DISTINCT FROM OLD.refund_reason
     OR NEW.approval_request_id IS DISTINCT FROM OLD.approval_request_id
     OR NEW.source_type IS DISTINCT FROM OLD.source_type
     OR NEW.source_reference_id IS DISTINCT FROM OLD.source_reference_id
     OR NEW.requested_by IS DISTINCT FROM OLD.requested_by
     OR NEW.requested_at IS DISTINCT FROM OLD.requested_at
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Submitted finance_refunds fields cannot be modified after creation.'
      USING ERRCODE = '55000';
  END IF;

  IF OLD.refund_status IN ('paid', 'rejected', 'cancelled') THEN
    RAISE EXCEPTION 'Refund in terminal status % cannot be modified.', OLD.refund_status
      USING ERRCODE = '55000';
  END IF;

  IF OLD.refund_status = 'pending_approval' THEN
    IF NEW.refund_status NOT IN ('approved', 'rejected', 'cancelled') THEN
      RAISE EXCEPTION 'Invalid refund status transition from pending_approval to %.', NEW.refund_status
        USING ERRCODE = '23514';
    END IF;
    IF NEW.refund_status = 'approved' AND (NEW.approved_by IS NULL OR NEW.approved_by = OLD.requested_by) THEN
      RAISE EXCEPTION 'Self-approval or missing checker is forbidden on finance_refunds.'
        USING ERRCODE = '23514';
    END IF;
  ELSIF OLD.refund_status = 'approved' THEN
    IF NEW.refund_status NOT IN ('paid', 'cancelled') THEN
      RAISE EXCEPTION 'Invalid refund status transition from approved to %.', NEW.refund_status
        USING ERRCODE = '23514';
    END IF;
    IF NEW.approved_by IS DISTINCT FROM OLD.approved_by OR NEW.approved_at IS DISTINCT FROM OLD.approved_at THEN
      RAISE EXCEPTION 'Approval metadata on finance_refunds cannot be altered after approval.'
        USING ERRCODE = '55000';
    END IF;
  END IF;

  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_finance_refunds_guard ON finance_refunds;
CREATE TRIGGER trg_finance_refunds_guard
  BEFORE INSERT OR UPDATE OR DELETE ON finance_refunds
  FOR EACH ROW EXECUTE FUNCTION guard_finance_refund_integrity();
