-- Module 7: Complete Fees, Invoices, Waivers, Payments, Receipts & Financial Ledger.
-- Additive, versioned, idempotent migration preserving all prior module data.

-- 1. Granular RBAC permissions for Finance.
INSERT INTO permissions (code, module, display_name, description) VALUES
  ('finance.structures.manage', 'Finance', 'Manage fee structures', 'Create and manage fee categories and class-wise fee structures.'),
  ('finance.invoices.manage', 'Finance', 'Manage fee invoices', 'Generate individual or bulk student fee invoices and cancel unpaid drafts.'),
  ('finance.payments.record', 'Finance', 'Record payments & receipts', 'Collect student fee payments and issue sequential receipts.'),
  ('finance.waivers.manage', 'Finance', 'Apply waivers & discounts', 'Grant audited scholarships, sibling discounts, or fee waivers.'),
  ('finance.payments.refund', 'Finance', 'Reverse payments', 'Authorize audited payment reversals/refunds restoring invoice balances.'),
  ('finance.reports.read', 'Finance', 'View financial reports', 'View collection summaries, outstanding dues, and immutable ledger.')
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (role_code, permission_code)
SELECT 'admin', code FROM permissions WHERE module = 'Finance'
ON CONFLICT (role_code, permission_code) DO NOTHING;

INSERT INTO role_permissions (role_code, permission_code) VALUES
  ('accountant', 'finance.read'),
  ('accountant', 'finance.structures.manage'),
  ('accountant', 'finance.invoices.manage'),
  ('accountant', 'finance.payments.record'),
  ('accountant', 'finance.waivers.manage'),
  ('accountant', 'finance.reports.read'),
  ('principal', 'finance.read'),
  ('principal', 'finance.waivers.manage'),
  ('principal', 'finance.payments.refund'),
  ('principal', 'finance.reports.read'),
  ('student', 'finance.read'),
  ('parent', 'finance.read')
ON CONFLICT (role_code, permission_code) DO NOTHING;

-- 2. Sequential numbering table (concurrency-safe via row-level FOR UPDATE lock).
CREATE TABLE IF NOT EXISTS finance_sequences (
  seq_key TEXT PRIMARY KEY,
  last_value BIGINT NOT NULL DEFAULT 0
);

-- 3. Fee categories and class-wise fee structures.
CREATE TABLE IF NOT EXISTS fee_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  code TEXT NOT NULL,
  frequency TEXT NOT NULL DEFAULT 'monthly' CHECK (
    frequency IN ('monthly', 'term', 'annual', 'one_time')
  ),
  description TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_fee_categories_code_lower ON fee_categories (LOWER(code));

CREATE TABLE IF NOT EXISTS fee_structures (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  academic_year_id UUID NOT NULL REFERENCES academic_years(id) ON DELETE RESTRICT,
  class_id UUID NOT NULL REFERENCES school_classes(id) ON DELETE RESTRICT,
  category_id UUID NOT NULL REFERENCES fee_categories(id) ON DELETE RESTRICT,
  amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
  due_day SMALLINT NOT NULL DEFAULT 10 CHECK (due_day BETWEEN 1 AND 28),
  description TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_fee_structures_unique_active
  ON fee_structures (academic_year_id, class_id, category_id)
  WHERE status = 'active';

-- 4. Student fee invoices and line items.
CREATE TABLE IF NOT EXISTS student_fee_invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_number TEXT NOT NULL UNIQUE,
  student_id UUID NOT NULL REFERENCES students(id) ON DELETE RESTRICT,
  academic_year_id UUID NOT NULL REFERENCES academic_years(id) ON DELETE RESTRICT,
  class_id UUID NOT NULL REFERENCES school_classes(id) ON DELETE RESTRICT,
  billing_period TEXT NOT NULL,
  issue_date DATE NOT NULL DEFAULT CURRENT_DATE,
  due_date DATE NOT NULL,
  subtotal_amount NUMERIC(12, 2) NOT NULL CHECK (subtotal_amount >= 0),
  discount_amount NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
  net_amount NUMERIC(12, 2) NOT NULL CHECK (net_amount >= 0),
  paid_amount NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (paid_amount >= 0),
  balance_amount NUMERIC(12, 2) NOT NULL CHECK (balance_amount >= 0),
  status TEXT NOT NULL DEFAULT 'unpaid' CHECK (
    status IN ('unpaid', 'partial', 'paid', 'overdue', 'cancelled')
  ),
  notes TEXT,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT invoice_due_gte_issue CHECK (due_date >= issue_date),
  CONSTRAINT invoice_discount_lte_subtotal CHECK (discount_amount <= subtotal_amount),
  CONSTRAINT invoice_net_equation CHECK (net_amount = subtotal_amount - discount_amount),
  CONSTRAINT invoice_balance_equation CHECK (balance_amount = net_amount - paid_amount)
);

CREATE INDEX IF NOT EXISTS idx_fee_invoices_student ON student_fee_invoices (student_id, issue_date DESC);
CREATE INDEX IF NOT EXISTS idx_fee_invoices_status ON student_fee_invoices (status, due_date);
CREATE UNIQUE INDEX IF NOT EXISTS idx_fee_invoices_unique_period
  ON student_fee_invoices (student_id, academic_year_id, LOWER(billing_period))
  WHERE status <> 'cancelled';

CREATE TABLE IF NOT EXISTS student_fee_invoice_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id UUID NOT NULL REFERENCES student_fee_invoices(id) ON DELETE CASCADE,
  category_id UUID REFERENCES fee_categories(id) ON DELETE SET NULL,
  description TEXT NOT NULL,
  amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0)
);

-- 5. Immutable waivers / scholarships / discounts.
CREATE TABLE IF NOT EXISTS fee_waivers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id UUID NOT NULL REFERENCES student_fee_invoices(id) ON DELETE RESTRICT,
  student_id UUID NOT NULL REFERENCES students(id) ON DELETE RESTRICT,
  waiver_type TEXT NOT NULL CHECK (
    waiver_type IN ('scholarship', 'discount', 'sibling', 'hardship', 'other')
  ),
  amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
  reason TEXT NOT NULL,
  approved_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 6. Payments and sequential receipts.
CREATE TABLE IF NOT EXISTS fee_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_number TEXT NOT NULL UNIQUE,
  invoice_id UUID NOT NULL REFERENCES student_fee_invoices(id) ON DELETE RESTRICT,
  student_id UUID NOT NULL REFERENCES students(id) ON DELETE RESTRICT,
  amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
  payment_method TEXT NOT NULL CHECK (
    payment_method IN ('cash', 'bank_transfer', 'cheque', 'card', 'mobile_money', 'other')
  ),
  reference_number TEXT,
  payment_date DATE NOT NULL DEFAULT CURRENT_DATE,
  status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('completed', 'reversed')),
  notes TEXT,
  reversal_reason TEXT,
  reversed_by UUID REFERENCES users(id) ON DELETE SET NULL,
  reversed_at TIMESTAMPTZ,
  received_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_fee_payments_invoice ON fee_payments (invoice_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_fee_payments_date ON fee_payments (payment_date DESC);

-- 7. Append-only financial ledger for auditability.
CREATE TABLE IF NOT EXISTS finance_ledger_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  entry_date DATE NOT NULL DEFAULT CURRENT_DATE,
  student_id UUID NOT NULL REFERENCES students(id) ON DELETE RESTRICT,
  invoice_id UUID REFERENCES student_fee_invoices(id) ON DELETE RESTRICT,
  payment_id UUID REFERENCES fee_payments(id) ON DELETE RESTRICT,
  waiver_id UUID REFERENCES fee_waivers(id) ON DELETE RESTRICT,
  entry_type TEXT NOT NULL CHECK (
    entry_type IN (
      'invoice_issued',
      'waiver_applied',
      'payment_received',
      'payment_reversed',
      'invoice_cancelled'
    )
  ),
  debit_amount NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (debit_amount >= 0),
  credit_amount NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (credit_amount >= 0),
  description TEXT NOT NULL,
  recorded_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_finance_ledger_created ON finance_ledger_entries (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_finance_ledger_student ON finance_ledger_entries (student_id, created_at DESC);
