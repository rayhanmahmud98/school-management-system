-- Module 4: Academic Years, Classes, Sections, Subjects, Teacher Assignments, and Class Routines.
-- Additive, versioned, idempotent migration preserving all Phase 0, Module 1, Module 2, and Module 3 data.

-- 1. Extend RBAC permissions with granular Module 4 academic permissions.
INSERT INTO permissions (code, module, display_name, description) VALUES
  ('academics.years.manage', 'Academics', 'Manage academic years', 'Create, edit, activate, and archive academic years.'),
  ('academics.classes.manage', 'Academics', 'Manage classes & sections', 'Create, edit, and archive classes and sections including capacities and class teachers.'),
  ('academics.subjects.manage', 'Academics', 'Manage subjects', 'Create, edit, activate, and archive subjects and class mappings.'),
  ('academics.assignments.manage', 'Academics', 'Manage teacher assignments', 'Assign and update teacher-subject-section allocations while preserving history.'),
  ('academics.routines.manage', 'Academics', 'Manage class routines', 'Create, edit, copy, and archive timetable periods with conflict detection.'),
  ('academics.placements.manage', 'Academics', 'Manage student placements', 'Assign students to validated academic years, classes, and sections within capacity.')
ON CONFLICT (code) DO NOTHING;

-- Grant full granular academic permissions to admin and principal.
INSERT INTO role_permissions (role_code, permission_code)
SELECT role_name, perm_code
FROM (VALUES ('admin'), ('principal')) AS r(role_name)
CROSS JOIN (
  VALUES
    ('academics.read'),
    ('academics.years.manage'),
    ('academics.classes.manage'),
    ('academics.subjects.manage'),
    ('academics.assignments.manage'),
    ('academics.routines.manage'),
    ('academics.placements.manage')
) AS p(perm_code)
ON CONFLICT (role_code, permission_code) DO NOTHING;

-- 2. Academic Years.
CREATE TABLE IF NOT EXISTS academic_years (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  code TEXT NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'active', 'archived')),
  is_active BOOLEAN NOT NULL DEFAULT FALSE,
  allow_overlap BOOLEAN NOT NULL DEFAULT FALSE,
  description TEXT,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT academic_years_date_order CHECK (end_date > start_date),
  CONSTRAINT academic_years_active_status_sync CHECK (
    (is_active = TRUE AND status = 'active') OR (is_active = FALSE AND status <> 'active')
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_academic_years_code_lower ON academic_years (LOWER(code));
CREATE UNIQUE INDEX IF NOT EXISTS idx_academic_years_name_lower ON academic_years (LOWER(name));
CREATE UNIQUE INDEX IF NOT EXISTS idx_academic_years_single_active
  ON academic_years (is_active)
  WHERE is_active = TRUE;
CREATE INDEX IF NOT EXISTS idx_academic_years_dates ON academic_years (start_date DESC, end_date DESC);

-- 3. Classes.
CREATE TABLE IF NOT EXISTS school_classes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  code TEXT NOT NULL,
  display_order INTEGER NOT NULL DEFAULT 0 CHECK (display_order >= 0),
  capacity INTEGER CHECK (capacity IS NULL OR capacity > 0),
  description TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_school_classes_code_lower ON school_classes (LOWER(code));
CREATE UNIQUE INDEX IF NOT EXISTS idx_school_classes_name_lower ON school_classes (LOWER(name));
CREATE INDEX IF NOT EXISTS idx_school_classes_order ON school_classes (display_order ASC, LOWER(name) ASC);

-- 4. Sections (scoped to class + academic year).
CREATE TABLE IF NOT EXISTS class_sections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  class_id UUID NOT NULL REFERENCES school_classes(id) ON DELETE RESTRICT,
  academic_year_id UUID NOT NULL REFERENCES academic_years(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  room_label TEXT,
  capacity INTEGER NOT NULL CHECK (capacity > 0),
  class_teacher_staff_id UUID REFERENCES staff_members(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_class_sections_unique
  ON class_sections (academic_year_id, class_id, LOWER(name));
CREATE INDEX IF NOT EXISTS idx_class_sections_class_year
  ON class_sections (academic_year_id, class_id, status);
CREATE INDEX IF NOT EXISTS idx_class_sections_teacher
  ON class_sections (class_teacher_staff_id)
  WHERE class_teacher_staff_id IS NOT NULL;

-- 5. Subjects and Class-Subject mappings.
CREATE TABLE IF NOT EXISTS subjects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  code TEXT NOT NULL,
  subject_type TEXT NOT NULL DEFAULT 'core' CHECK (
    subject_type IN ('core', 'elective', 'optional', 'lab', 'activity')
  ),
  description TEXT,
  full_marks NUMERIC(6, 2) NOT NULL CHECK (full_marks > 0),
  pass_marks NUMERIC(6, 2) NOT NULL CHECK (pass_marks >= 0),
  is_optional BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT subjects_pass_le_full CHECK (pass_marks <= full_marks)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_subjects_code_lower ON subjects (LOWER(code));
CREATE INDEX IF NOT EXISTS idx_subjects_name_lower ON subjects (LOWER(name));

CREATE TABLE IF NOT EXISTS class_subjects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  class_id UUID NOT NULL REFERENCES school_classes(id) ON DELETE RESTRICT,
  subject_id UUID NOT NULL REFERENCES subjects(id) ON DELETE RESTRICT,
  is_optional BOOLEAN NOT NULL DEFAULT FALSE,
  full_marks_override NUMERIC(6, 2) CHECK (full_marks_override IS NULL OR full_marks_override > 0),
  pass_marks_override NUMERIC(6, 2) CHECK (pass_marks_override IS NULL OR pass_marks_override >= 0),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT class_subjects_unique UNIQUE (class_id, subject_id),
  CONSTRAINT class_subjects_override_order CHECK (
    full_marks_override IS NULL OR pass_marks_override IS NULL OR pass_marks_override <= full_marks_override
  )
);

CREATE INDEX IF NOT EXISTS idx_class_subjects_subject ON class_subjects (subject_id);

-- 6. History-preserving teacher-subject-section assignments.
CREATE TABLE IF NOT EXISTS teacher_assignments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  academic_year_id UUID NOT NULL REFERENCES academic_years(id) ON DELETE RESTRICT,
  class_id UUID NOT NULL REFERENCES school_classes(id) ON DELETE RESTRICT,
  section_id UUID NOT NULL REFERENCES class_sections(id) ON DELETE RESTRICT,
  subject_id UUID NOT NULL REFERENCES subjects(id) ON DELETE RESTRICT,
  staff_id UUID NOT NULL REFERENCES staff_members(id) ON DELETE RESTRICT,
  effective_from DATE NOT NULL,
  effective_to DATE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'ended')),
  notes TEXT,
  assigned_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT teacher_assignments_date_order CHECK (
    effective_to IS NULL OR effective_to >= effective_from
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_teacher_assignments_active_unique
  ON teacher_assignments (academic_year_id, section_id, subject_id, staff_id)
  WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_teacher_assignments_staff
  ON teacher_assignments (staff_id, status, academic_year_id);
CREATE INDEX IF NOT EXISTS idx_teacher_assignments_section
  ON teacher_assignments (section_id, status);

-- 7. Class routines / weekly timetable periods.
CREATE TABLE IF NOT EXISTS class_routines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  academic_year_id UUID NOT NULL REFERENCES academic_years(id) ON DELETE RESTRICT,
  class_id UUID NOT NULL REFERENCES school_classes(id) ON DELETE RESTRICT,
  section_id UUID NOT NULL REFERENCES class_sections(id) ON DELETE RESTRICT,
  day_of_week SMALLINT NOT NULL CHECK (day_of_week BETWEEN 0 AND 6),
  period_number SMALLINT NOT NULL CHECK (period_number >= 1 AND period_number <= 20),
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  subject_id UUID NOT NULL REFERENCES subjects(id) ON DELETE RESTRICT,
  teacher_staff_id UUID NOT NULL REFERENCES staff_members(id) ON DELETE RESTRICT,
  room TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  notes TEXT,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT class_routines_time_order CHECK (end_time > start_time)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_class_routines_active_slot
  ON class_routines (academic_year_id, section_id, day_of_week, period_number)
  WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_class_routines_teacher_lookup
  ON class_routines (academic_year_id, day_of_week, teacher_staff_id, start_time, end_time)
  WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_class_routines_room_lookup
  ON class_routines (academic_year_id, day_of_week, LOWER(room), start_time, end_time)
  WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_class_routines_section_lookup
  ON class_routines (academic_year_id, section_id, day_of_week, start_time, end_time)
  WHERE status = 'active';

-- 8. Additive normalized FK links on Module 2 student_enrollments (preserves all existing text history).
ALTER TABLE student_enrollments
  ADD COLUMN IF NOT EXISTS academic_year_id UUID REFERENCES academic_years(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS class_id UUID REFERENCES school_classes(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS section_id UUID REFERENCES class_sections(id) ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS idx_student_enrollments_section_id
  ON student_enrollments (section_id)
  WHERE is_current = TRUE AND section_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_student_enrollments_class_id
  ON student_enrollments (class_id)
  WHERE is_current = TRUE AND class_id IS NOT NULL;
