-- Module 3: Teachers and Staff Management.
-- Additive, versioned, idempotent migration preserving all Phase 0, Module 1, and Module 2 data.

-- 1. Sequence for human-readable unique employee codes (e.g. EMP-2026-0001).
CREATE SEQUENCE IF NOT EXISTS staff_code_seq START WITH 1 INCREMENT BY 1;

-- 2. Extend RBAC permission catalog with granular Module 3 permissions.
INSERT INTO permissions (code, module, display_name, description) VALUES
  ('staff.create', 'Staff', 'Register teachers & staff', 'Onboard new teacher and non-teaching staff records.'),
  ('staff.update', 'Staff', 'Update teachers & staff', 'Edit staff personal details, photographs, and qualifications.'),
  ('staff.archive', 'Staff', 'Manage staff status', 'Record leave, suspension, resignation, termination, retirement, or archival without deleting history.'),
  ('staff.assignments.manage', 'Staff', 'Manage staff assignments', 'Promote or transfer staff across departments, designations, and employment types while preserving history.'),
  ('staff.documents.read', 'Staff', 'View staff documents', 'View metadata and download protected staff documents.'),
  ('staff.documents.manage', 'Staff', 'Manage staff documents', 'Upload and archive protected staff documents.')
ON CONFLICT (code) DO NOTHING;

-- Grant full granular staff permissions to admin and principal.
INSERT INTO role_permissions (role_code, permission_code)
SELECT role_name, perm_code
FROM (VALUES ('admin'), ('principal')) AS r(role_name)
CROSS JOIN (
  VALUES
    ('staff.read'),
    ('staff.create'),
    ('staff.update'),
    ('staff.archive'),
    ('staff.assignments.manage'),
    ('staff.documents.read'),
    ('staff.documents.manage')
) AS p(perm_code)
ON CONFLICT (role_code, permission_code) DO NOTHING;

-- Grant staff directory read access to accountant and staff roles (least privilege).
INSERT INTO role_permissions (role_code, permission_code) VALUES
  ('accountant', 'staff.read'),
  ('staff', 'staff.read')
ON CONFLICT (role_code, permission_code) DO NOTHING;

-- 3. Core staff_members table (teachers and all non-teaching personnel).
CREATE TABLE IF NOT EXISTS staff_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_code TEXT NOT NULL UNIQUE,
  user_id UUID UNIQUE REFERENCES users(id) ON DELETE SET NULL,
  staff_type TEXT NOT NULL CHECK (
    staff_type IN ('teacher', 'administrator', 'support', 'librarian', 'accountant', 'driver', 'other')
  ),
  full_name TEXT NOT NULL,
  email TEXT,
  phone TEXT NOT NULL,
  date_of_birth DATE,
  gender TEXT NOT NULL DEFAULT 'unspecified' CHECK (
    gender IN ('male', 'female', 'other', 'unspecified')
  ),
  blood_group TEXT CHECK (
    blood_group IS NULL OR blood_group IN ('A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-')
  ),
  nationality TEXT,
  present_address TEXT NOT NULL,
  permanent_address TEXT NOT NULL,
  emergency_contact_name TEXT,
  emergency_contact_phone TEXT,
  emergency_contact_relation TEXT,
  joining_date DATE NOT NULL,
  employment_type TEXT NOT NULL DEFAULT 'full_time' CHECK (
    employment_type IN ('full_time', 'part_time', 'contract', 'visiting')
  ),
  department TEXT NOT NULL,
  designation TEXT NOT NULL,
  primary_subject TEXT,
  salary_grade TEXT,
  photo_data BYTEA,
  photo_mime TEXT,
  employment_status TEXT NOT NULL DEFAULT 'active' CHECK (
    employment_status IN ('active', 'on_leave', 'suspended', 'resigned', 'terminated', 'retired', 'archived')
  ),
  status_reason TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT staff_members_photo_mime_check CHECK (
    photo_mime IS NULL OR photo_mime IN ('image/jpeg', 'image/png', 'image/webp')
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_staff_members_email_lower
  ON staff_members (LOWER(email))
  WHERE email IS NOT NULL AND email <> '';
CREATE INDEX IF NOT EXISTS idx_staff_members_full_name_lower ON staff_members (LOWER(full_name));
CREATE INDEX IF NOT EXISTS idx_staff_members_type ON staff_members (staff_type);
CREATE INDEX IF NOT EXISTS idx_staff_members_department_lower ON staff_members (LOWER(department));
CREATE INDEX IF NOT EXISTS idx_staff_members_status ON staff_members (employment_status);
CREATE INDEX IF NOT EXISTS idx_staff_members_joining_date ON staff_members (joining_date DESC);
CREATE INDEX IF NOT EXISTS idx_staff_members_created_at ON staff_members (created_at DESC);

-- 4. Append-only staff employment and assignment history ledger.
-- Previous rows are NEVER overwritten on promotion, transfer, leave, or reinstatement.
CREATE TABLE IF NOT EXISTS staff_employment_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_id UUID NOT NULL REFERENCES staff_members(id) ON DELETE RESTRICT,
  event_type TEXT NOT NULL CHECK (
    event_type IN (
      'hired',
      'promotion',
      'transfer',
      'role_change',
      'on_leave',
      'suspended',
      'reinstated',
      'resigned',
      'terminated',
      'retired',
      'archived'
    )
  ),
  department TEXT NOT NULL,
  designation TEXT NOT NULL,
  employment_type TEXT NOT NULL CHECK (
    employment_type IN ('full_time', 'part_time', 'contract', 'visiting')
  ),
  effective_date DATE NOT NULL,
  ended_date DATE,
  is_current BOOLEAN NOT NULL DEFAULT FALSE,
  reason TEXT,
  notes TEXT,
  recorded_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT staff_employment_history_date_order CHECK (
    ended_date IS NULL OR ended_date >= effective_date
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_staff_history_single_current
  ON staff_employment_history (staff_id)
  WHERE is_current = TRUE;

CREATE INDEX IF NOT EXISTS idx_staff_history_staff_id
  ON staff_employment_history (staff_id, effective_date DESC, created_at DESC);

-- 5. Staff qualifications and certifications (soft-archivable).
CREATE TABLE IF NOT EXISTS staff_qualifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_id UUID NOT NULL REFERENCES staff_members(id) ON DELETE RESTRICT,
  qualification_type TEXT NOT NULL CHECK (
    qualification_type IN ('degree', 'diploma', 'certification', 'training', 'license')
  ),
  title TEXT NOT NULL,
  institution TEXT NOT NULL,
  field_of_study TEXT,
  year_completed INTEGER CHECK (year_completed IS NULL OR (year_completed >= 1950 AND year_completed <= 2100)),
  grade_or_score TEXT,
  notes TEXT,
  archived_at TIMESTAMPTZ,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_staff_qualifications_staff_id
  ON staff_qualifications (staff_id, year_completed DESC NULLS LAST, created_at DESC)
  WHERE archived_at IS NULL;

-- 6. Protected staff documents stored in PostgreSQL BYTEA (max 5 MB).
CREATE TABLE IF NOT EXISTS staff_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_id UUID NOT NULL REFERENCES staff_members(id) ON DELETE RESTRICT,
  document_type TEXT NOT NULL CHECK (
    document_type IN (
      'cv_resume',
      'identity_proof',
      'degree_certificate',
      'contract_letter',
      'experience_letter',
      'medical_record',
      'other'
    )
  ),
  title TEXT NOT NULL,
  original_filename TEXT NOT NULL,
  mime_type TEXT NOT NULL CHECK (
    mime_type IN ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')
  ),
  file_size_bytes INTEGER NOT NULL CHECK (file_size_bytes > 0 AND file_size_bytes <= 5242880),
  content_bytes BYTEA NOT NULL,
  notes TEXT,
  uploaded_by UUID REFERENCES users(id) ON DELETE SET NULL,
  archived_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_staff_documents_staff_id
  ON staff_documents (staff_id, created_at DESC)
  WHERE archived_at IS NULL;
