-- Module 8: Complete Library Management.
-- Additive, versioned, idempotent migration preserving all prior module data.

-- 1. Granular RBAC permissions for Library Management.
INSERT INTO permissions (code, module, display_name, description) VALUES
  ('library.config.manage', 'Library', 'Manage library settings', 'Configure library profile, categories, authors, publishers, languages, locations, and borrowing policies.'),
  ('library.catalog.manage', 'Library', 'Manage book catalog', 'Add, edit, bulk-import, and archive book titles and metadata.'),
  ('library.inventory.manage', 'Library', 'Manage book inventory', 'Register physical copies, transfer shelves, and record audited inventory adjustments.'),
  ('library.circulation.issue', 'Library', 'Issue books', 'Issue available physical copies to eligible students and staff.'),
  ('library.circulation.return', 'Library', 'Receive returned books', 'Process returns, condition checks, late days, and damage/loss assessments.'),
  ('library.circulation.renew', 'Library', 'Renew loans', 'Renew eligible book loans subject to borrowing policies and reservation queue.'),
  ('library.reservations.manage', 'Library', 'Manage reservations', 'Manage reservation queue, cancellations, expiry, and fulfillment.'),
  ('library.fines.manage', 'Library', 'Manage library fines', 'Assess, waive, or forward student library fines to Finance invoicing.'),
  ('library.reports.read', 'Library', 'View library reports', 'Access inventory, overdue, circulation, popular books, and fine assessment reports.')
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (role_code, permission_code)
SELECT 'admin', code FROM permissions WHERE module = 'Library'
ON CONFLICT (role_code, permission_code) DO NOTHING;

INSERT INTO role_permissions (role_code, permission_code) VALUES
  ('principal', 'library.read'),
  ('principal', 'library.reports.read'),
  ('principal', 'library.fines.manage'),
  ('teacher', 'library.read'),
  ('staff', 'library.read'),
  ('staff', 'library.circulation.issue'),
  ('staff', 'library.circulation.return'),
  ('staff', 'library.circulation.renew'),
  ('staff', 'library.reservations.manage'),
  ('staff', 'library.inventory.manage'),
  ('staff', 'library.catalog.manage'),
  ('staff', 'library.reports.read'),
  ('student', 'library.read'),
  ('parent', 'library.read')
ON CONFLICT (role_code, permission_code) DO NOTHING;

-- 2. Library profile & configurable borrowing policies (singleton key='default').
CREATE TABLE IF NOT EXISTS library_settings (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  library_name TEXT NOT NULL DEFAULT 'School Monitor Library',
  opening_hours TEXT,
  contact_email TEXT,
  contact_phone TEXT,
  student_max_books SMALLINT NOT NULL DEFAULT 3 CHECK (student_max_books BETWEEN 0 AND 50),
  staff_max_books SMALLINT NOT NULL DEFAULT 5 CHECK (staff_max_books BETWEEN 0 AND 50),
  student_loan_days SMALLINT NOT NULL DEFAULT 14 CHECK (student_loan_days BETWEEN 1 AND 365),
  staff_loan_days SMALLINT NOT NULL DEFAULT 30 CHECK (staff_loan_days BETWEEN 1 AND 365),
  max_renewals SMALLINT NOT NULL DEFAULT 2 CHECK (max_renewals BETWEEN 0 AND 20),
  grace_period_days SMALLINT NOT NULL DEFAULT 0 CHECK (grace_period_days BETWEEN 0 AND 30),
  daily_late_fee NUMERIC(10, 2) NOT NULL DEFAULT 0.00 CHECK (daily_late_fee >= 0),
  max_late_fee NUMERIC(10, 2) NOT NULL DEFAULT 500.00 CHECK (max_late_fee >= 0),
  default_lost_charge NUMERIC(10, 2) NOT NULL DEFAULT 0.00 CHECK (default_lost_charge >= 0),
  default_damage_charge NUMERIC(10, 2) NOT NULL DEFAULT 0.00 CHECK (default_damage_charge >= 0),
  block_on_overdue BOOLEAN NOT NULL DEFAULT TRUE,
  reservation_hold_days SMALLINT NOT NULL DEFAULT 3 CHECK (reservation_hold_days BETWEEN 1 AND 30),
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO library_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- 3. Reference catalogs: categories, authors, publishers, languages, shelves/locations.
CREATE TABLE IF NOT EXISTS library_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  code TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_library_categories_code_lower ON library_categories (LOWER(code));

CREATE TABLE IF NOT EXISTS library_authors (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name TEXT NOT NULL,
  biography TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_library_authors_name_lower ON library_authors (LOWER(full_name));

CREATE TABLE IF NOT EXISTS library_publishers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  website TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_library_publishers_name_lower ON library_publishers (LOWER(name));

CREATE TABLE IF NOT EXISTS library_languages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  code TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_library_languages_code_lower ON library_languages (LOWER(code));

CREATE TABLE IF NOT EXISTS library_locations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  shelf_code TEXT NOT NULL,
  floor_label TEXT,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_library_locations_shelf_lower ON library_locations (LOWER(shelf_code));

-- 4. Book titles (bibliographic catalog separated from physical copies).
CREATE TABLE IF NOT EXISTS library_books (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  isbn TEXT,
  author_id UUID REFERENCES library_authors(id) ON DELETE SET NULL,
  publisher_id UUID REFERENCES library_publishers(id) ON DELETE SET NULL,
  category_id UUID REFERENCES library_categories(id) ON DELETE SET NULL,
  language_id UUID REFERENCES library_languages(id) ON DELETE SET NULL,
  edition TEXT,
  publication_year SMALLINT CHECK (publication_year IS NULL OR publication_year BETWEEN 1400 AND 2100),
  description TEXT,
  cover_image_url TEXT,
  default_location_id UUID REFERENCES library_locations(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_library_books_isbn_unique
  ON library_books (LOWER(isbn))
  WHERE isbn IS NOT NULL AND isbn <> '' AND status = 'active';
CREATE INDEX IF NOT EXISTS idx_library_books_title_lower ON library_books (LOWER(title));
CREATE INDEX IF NOT EXISTS idx_library_books_category ON library_books (category_id);

-- 5. Physical book copies with unique accession numbers.
CREATE TABLE IF NOT EXISTS library_book_copies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  book_id UUID NOT NULL REFERENCES library_books(id) ON DELETE RESTRICT,
  accession_number TEXT NOT NULL,
  location_id UUID REFERENCES library_locations(id) ON DELETE SET NULL,
  purchase_date DATE,
  purchase_price NUMERIC(12, 2) CHECK (purchase_price IS NULL OR purchase_price >= 0),
  condition_notes TEXT,
  status TEXT NOT NULL DEFAULT 'available' CHECK (
    status IN ('available', 'issued', 'reserved', 'lost', 'damaged', 'under_maintenance')
  ),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_library_copies_accession_lower
  ON library_book_copies (LOWER(accession_number));
CREATE INDEX IF NOT EXISTS idx_library_copies_book_status ON library_book_copies (book_id, status);

-- 6. Inventory adjustments & shelf transfer audit history.
CREATE TABLE IF NOT EXISTS library_inventory_adjustments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  copy_id UUID NOT NULL REFERENCES library_book_copies(id) ON DELETE RESTRICT,
  action_type TEXT NOT NULL CHECK (action_type IN ('status_change', 'shelf_transfer', 'registration')),
  previous_status TEXT,
  new_status TEXT,
  previous_location_id UUID REFERENCES library_locations(id) ON DELETE SET NULL,
  new_location_id UUID REFERENCES library_locations(id) ON DELETE SET NULL,
  reason TEXT NOT NULL,
  acted_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 7. Book loans (issue, return, renewal) referencing existing students/staff directly.
CREATE TABLE IF NOT EXISTS library_loans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  copy_id UUID NOT NULL REFERENCES library_book_copies(id) ON DELETE RESTRICT,
  book_id UUID NOT NULL REFERENCES library_books(id) ON DELETE RESTRICT,
  borrower_type TEXT NOT NULL CHECK (borrower_type IN ('student', 'staff')),
  student_id UUID REFERENCES students(id) ON DELETE RESTRICT,
  staff_id UUID REFERENCES staff_members(id) ON DELETE RESTRICT,
  issue_date DATE NOT NULL DEFAULT CURRENT_DATE,
  due_date DATE NOT NULL,
  return_date DATE,
  status TEXT NOT NULL DEFAULT 'issued' CHECK (
    status IN ('issued', 'returned', 'lost', 'damaged')
  ),
  renewal_count SMALLINT NOT NULL DEFAULT 0 CHECK (renewal_count >= 0),
  issued_by UUID REFERENCES users(id) ON DELETE SET NULL,
  received_by UUID REFERENCES users(id) ON DELETE SET NULL,
  return_condition TEXT,
  late_days INTEGER NOT NULL DEFAULT 0 CHECK (late_days >= 0),
  notes TEXT,
  return_remarks TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT library_loans_borrower_xor CHECK (
    (borrower_type = 'student' AND student_id IS NOT NULL AND staff_id IS NULL) OR
    (borrower_type = 'staff' AND staff_id IS NOT NULL AND student_id IS NULL)
  ),
  CONSTRAINT library_loans_due_gte_issue CHECK (due_date >= issue_date)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_library_loans_single_active_copy
  ON library_loans (copy_id)
  WHERE status = 'issued';
CREATE INDEX IF NOT EXISTS idx_library_loans_student ON library_loans (student_id, status);
CREATE INDEX IF NOT EXISTS idx_library_loans_staff ON library_loans (staff_id, status);
CREATE INDEX IF NOT EXISTS idx_library_loans_due ON library_loans (due_date) WHERE status = 'issued';

CREATE TABLE IF NOT EXISTS library_loan_renewals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  loan_id UUID NOT NULL REFERENCES library_loans(id) ON DELETE RESTRICT,
  previous_due_date DATE NOT NULL,
  new_due_date DATE NOT NULL,
  reason TEXT,
  renewed_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 8. Reservations queue.
CREATE TABLE IF NOT EXISTS library_reservations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  book_id UUID NOT NULL REFERENCES library_books(id) ON DELETE RESTRICT,
  assigned_copy_id UUID REFERENCES library_book_copies(id) ON DELETE SET NULL,
  borrower_type TEXT NOT NULL CHECK (borrower_type IN ('student', 'staff')),
  student_id UUID REFERENCES students(id) ON DELETE RESTRICT,
  staff_id UUID REFERENCES staff_members(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (
    status IN ('queued', 'ready', 'fulfilled', 'cancelled', 'expired')
  ),
  reserved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ,
  fulfilled_at TIMESTAMPTZ,
  notes TEXT,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT library_reservations_borrower_xor CHECK (
    (borrower_type = 'student' AND student_id IS NOT NULL AND staff_id IS NULL) OR
    (borrower_type = 'staff' AND staff_id IS NOT NULL AND student_id IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_library_reservations_book_queue
  ON library_reservations (book_id, status, reserved_at ASC);

-- 9. Library fine assessments (integrated with Finance student_fee_invoices, NO competing ledger).
CREATE TABLE IF NOT EXISTS library_fines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  loan_id UUID NOT NULL REFERENCES library_loans(id) ON DELETE RESTRICT,
  borrower_type TEXT NOT NULL CHECK (borrower_type IN ('student', 'staff')),
  student_id UUID REFERENCES students(id) ON DELETE RESTRICT,
  staff_id UUID REFERENCES staff_members(id) ON DELETE RESTRICT,
  fine_type TEXT NOT NULL CHECK (fine_type IN ('late_return', 'lost_book', 'damage')),
  amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
  waived_amount NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (waived_amount >= 0),
  status TEXT NOT NULL DEFAULT 'assessed' CHECK (
    status IN ('assessed', 'waived', 'invoiced', 'settled')
  ),
  finance_invoice_id UUID REFERENCES student_fee_invoices(id) ON DELETE SET NULL,
  reason TEXT NOT NULL,
  waiver_reason TEXT,
  assessed_by UUID REFERENCES users(id) ON DELETE SET NULL,
  waived_by UUID REFERENCES users(id) ON DELETE SET NULL,
  assessed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT library_fines_waived_lte_amount CHECK (waived_amount <= amount),
  CONSTRAINT library_fines_borrower_xor CHECK (
    (borrower_type = 'student' AND student_id IS NOT NULL AND staff_id IS NULL) OR
    (borrower_type = 'staff' AND staff_id IS NOT NULL AND student_id IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_library_fines_status ON library_fines (status, assessed_at DESC);
