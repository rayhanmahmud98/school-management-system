-- Module 2: Student Admissions, Profiles, Guardians, Documents, and Lifecycle Management.
-- Additive, versioned, idempotent migration preserving all Phase 0 and Module 1 data.

-- 1. Sequence for human-readable unique student codes (e.g. STU-2026-0001).
CREATE SEQUENCE IF NOT EXISTS student_code_seq START WITH 1 INCREMENT BY 1;

-- 2. Extend RBAC permission catalog with granular Module 2 permissions.
INSERT INTO permissions (code, module, display_name, description) VALUES
  ('students.create', 'Students', 'Register students', 'Admit and register new student records.'),
  ('students.update', 'Students', 'Update students', 'Edit student personal profiles and photographs.'),
  ('students.archive', 'Students', 'Activate / archive students', 'Activate, deactivate, or archive student records without deleting history.'),
  ('students.manage_guardians', 'Students', 'Manage guardians', 'Create, edit, link, and unlink student guardian relationships.'),
  ('students.promote', 'Students', 'Promote students', 'Promote students to a new class or academic year while preserving history.'),
  ('students.transfer', 'Students', 'Transfer students', 'Transfer students between classes or sections while preserving history.'),
  ('students.withdraw', 'Students', 'Withdraw / graduate / re-admit', 'Record student withdrawals, graduations, and re-admissions.'),
  ('students.import', 'Students', 'Bulk import students', 'Validate and bulk import student admission batches.'),
  ('students.documents.read', 'Students', 'View student documents', 'View metadata and download protected student documents.'),
  ('students.documents.manage', 'Students', 'Manage student documents', 'Upload and archive protected student documents.')
ON CONFLICT (code) DO NOTHING;

-- Grant granular student permissions to admin and principal.
INSERT INTO role_permissions (role_code, permission_code)
SELECT role_name, perm_code
FROM (VALUES ('admin'), ('principal')) AS r(role_name)
CROSS JOIN (
  VALUES
    ('students.read'),
    ('students.create'),
    ('students.update'),
    ('students.archive'),
    ('students.manage_guardians'),
    ('students.promote'),
    ('students.transfer'),
    ('students.withdraw'),
    ('students.import'),
    ('students.documents.read'),
    ('students.documents.manage')
) AS p(perm_code)
ON CONFLICT (role_code, permission_code) DO NOTHING;

-- Grant document read access to teachers and intake permissions to staff.
INSERT INTO role_permissions (role_code, permission_code) VALUES
  ('teacher', 'students.documents.read'),
  ('staff', 'students.create'),
  ('staff', 'students.update'),
  ('staff', 'students.manage_guardians'),
  ('staff', 'students.documents.read')
ON CONFLICT (role_code, permission_code) DO NOTHING;

-- 3. Core students table.
CREATE TABLE IF NOT EXISTS students (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_code TEXT NOT NULL UNIQUE,
  admission_number TEXT NOT NULL,
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  full_name TEXT NOT NULL,
  photo_url TEXT,
  photo_data BYTEA,
  photo_mime TEXT,
  date_of_birth DATE NOT NULL,
  gender TEXT NOT NULL CHECK (gender IN ('male', 'female', 'other', 'unspecified')),
  blood_group TEXT CHECK (
    blood_group IS NULL OR blood_group IN ('A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-')
  ),
  nationality TEXT NOT NULL,
  present_address TEXT NOT NULL,
  permanent_address TEXT NOT NULL,
  admission_date DATE NOT NULL,
  previous_school TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (
    status IN ('active', 'inactive', 'withdrawn', 'graduated', 'archived')
  ),
  status_reason TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT students_photo_mime_check CHECK (
    photo_mime IS NULL OR photo_mime IN ('image/jpeg', 'image/png', 'image/webp')
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_students_admission_number_lower
  ON students (LOWER(admission_number));
CREATE INDEX IF NOT EXISTS idx_students_full_name_lower ON students (LOWER(full_name));
CREATE INDEX IF NOT EXISTS idx_students_status ON students (status);
CREATE INDEX IF NOT EXISTS idx_students_admission_date ON students (admission_date DESC);
CREATE INDEX IF NOT EXISTS idx_students_created_at ON students (created_at DESC);

-- 4. Append-only historical academic placement ledger.
-- Previous rows are NEVER overwritten when a student is promoted, transferred, or re-admitted.
CREATE TABLE IF NOT EXISTS student_enrollments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id UUID NOT NULL REFERENCES students(id) ON DELETE RESTRICT,
  academic_year TEXT NOT NULL,
  class_name TEXT NOT NULL,
  section_name TEXT NOT NULL,
  roll_number TEXT,
  event_type TEXT NOT NULL CHECK (
    event_type IN ('admission', 'assignment', 'promotion', 'transfer', 'year_transition', 'readmission')
  ),
  is_current BOOLEAN NOT NULL DEFAULT FALSE,
  effective_date DATE NOT NULL,
  ended_date DATE,
  notes TEXT,
  recorded_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT student_enrollments_date_order CHECK (
    ended_date IS NULL OR ended_date >= effective_date
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_student_enrollments_single_current
  ON student_enrollments (student_id)
  WHERE is_current = TRUE;

CREATE UNIQUE INDEX IF NOT EXISTS idx_student_enrollments_unique_active_roll
  ON student_enrollments (
    LOWER(academic_year),
    LOWER(class_name),
    LOWER(section_name),
    LOWER(roll_number)
  )
  WHERE is_current = TRUE AND roll_number IS NOT NULL AND roll_number <> '';

CREATE INDEX IF NOT EXISTS idx_student_enrollments_student_id
  ON student_enrollments (student_id, effective_date DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_student_enrollments_cohort
  ON student_enrollments (academic_year, class_name, section_name)
  WHERE is_current = TRUE;

-- 5. Append-only student lifecycle event log.
CREATE TABLE IF NOT EXISTS student_lifecycle_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id UUID NOT NULL REFERENCES students(id) ON DELETE RESTRICT,
  event_type TEXT NOT NULL CHECK (
    event_type IN (
      'admission',
      'assignment',
      'promotion',
      'transfer',
      'year_transition',
      'withdrawal',
      'graduation',
      'readmission',
      'activated',
      'deactivated',
      'archived'
    )
  ),
  effective_date DATE NOT NULL,
  from_academic_year TEXT,
  from_class TEXT,
  from_section TEXT,
  from_roll TEXT,
  to_academic_year TEXT,
  to_class TEXT,
  to_section TEXT,
  to_roll TEXT,
  reason TEXT,
  notes TEXT,
  recorded_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_student_lifecycle_student_id
  ON student_lifecycle_events (student_id, effective_date DESC, created_at DESC);

-- 6. Reusable guardians directory and student-guardian relationships.
CREATE TABLE IF NOT EXISTS guardians (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  full_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  email TEXT,
  occupation TEXT,
  address TEXT NOT NULL,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_guardians_full_name_lower ON guardians (LOWER(full_name));
CREATE INDEX IF NOT EXISTS idx_guardians_phone ON guardians (phone);
CREATE INDEX IF NOT EXISTS idx_guardians_email_lower
  ON guardians (LOWER(email))
  WHERE email IS NOT NULL AND email <> '';

CREATE TABLE IF NOT EXISTS student_guardians (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id UUID NOT NULL REFERENCES students(id) ON DELETE RESTRICT,
  guardian_id UUID NOT NULL REFERENCES guardians(id) ON DELETE RESTRICT,
  relationship TEXT NOT NULL CHECK (
    relationship IN ('father', 'mother', 'legal_guardian', 'grandparent', 'sibling', 'uncle_aunt', 'other')
  ),
  is_emergency_contact BOOLEAN NOT NULL DEFAULT FALSE,
  is_primary BOOLEAN NOT NULL DEFAULT FALSE,
  authorized_pickup BOOLEAN NOT NULL DEFAULT FALSE,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT student_guardians_unique_link UNIQUE (student_id, guardian_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_student_guardians_single_primary
  ON student_guardians (student_id)
  WHERE is_primary = TRUE;

CREATE INDEX IF NOT EXISTS idx_student_guardians_guardian_id
  ON student_guardians (guardian_id);

-- 7. Protected student documents stored in PostgreSQL BYTEA for ephemeral-safe durability.
CREATE TABLE IF NOT EXISTS student_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id UUID NOT NULL REFERENCES students(id) ON DELETE RESTRICT,
  document_type TEXT NOT NULL CHECK (
    document_type IN (
      'birth_certificate',
      'transfer_certificate',
      'photograph',
      'identity_proof',
      'medical_record',
      'academic_transcript',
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

CREATE INDEX IF NOT EXISTS idx_student_documents_student_id
  ON student_documents (student_id, created_at DESC)
  WHERE archived_at IS NULL;
