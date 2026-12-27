-- Module 6: Examination Management, Grading Policies, Marks Entry, Result Publication & Report Cards.
-- Additive, versioned, idempotent migration preserving all prior module data.

-- 1. Granular RBAC permissions for Examinations & Report Cards.
INSERT INTO permissions (code, module, display_name, description) VALUES
  ('exams.manage', 'Examinations', 'Manage examinations', 'Create, edit, and archive examinations and exam types.'),
  ('exams.schedules.manage', 'Examinations', 'Manage exam schedules', 'Create, update, and conflict-check subject schedules and invigilators.'),
  ('exams.components.manage', 'Examinations', 'Configure grading & components', 'Manage grading scales, grade bands, and assessment components.'),
  ('exams.marks.enter', 'Examinations', 'Enter marks', 'Enter, save draft, and submit student assessment marks.'),
  ('exams.marks.correct', 'Examinations', 'Correct marks', 'Apply audited corrections to submitted or published marks.'),
  ('exams.results.calculate', 'Examinations', 'Process results', 'Run the authoritative grading engine and compute results and merit ranks.'),
  ('exams.results.review', 'Examinations', 'Review results', 'Approve submitted examination results for publication.'),
  ('exams.results.publish', 'Examinations', 'Publish results', 'Publish and re-publish reviewed results with immutable history.'),
  ('exams.report_cards.read', 'Examinations', 'View report cards', 'Generate and print student report cards and transcripts.')
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (role_code, permission_code)
SELECT role_name, perm_code
FROM (VALUES ('admin'), ('principal')) AS r(role_name)
CROSS JOIN (
  VALUES
    ('exams.read'),
    ('exams.manage'),
    ('exams.schedules.manage'),
    ('exams.components.manage'),
    ('exams.marks.enter'),
    ('exams.marks.correct'),
    ('exams.results.calculate'),
    ('exams.results.review'),
    ('exams.results.publish'),
    ('exams.report_cards.read')
) AS p(perm_code)
ON CONFLICT (role_code, permission_code) DO NOTHING;

INSERT INTO role_permissions (role_code, permission_code) VALUES
  ('teacher', 'exams.read'),
  ('teacher', 'exams.marks.enter'),
  ('teacher', 'exams.report_cards.read'),
  ('student', 'exams.read'),
  ('student', 'exams.report_cards.read'),
  ('parent', 'exams.read'),
  ('parent', 'exams.report_cards.read')
ON CONFLICT (role_code, permission_code) DO NOTHING;

-- 2. Configurable grading scales and grade bands.
CREATE TABLE IF NOT EXISTS grading_scales (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  code TEXT NOT NULL,
  rounding_mode TEXT NOT NULL DEFAULT 'half_up' CHECK (
    rounding_mode IN ('none', 'half_up', 'floor', 'ceil')
  ),
  rounding_decimals SMALLINT NOT NULL DEFAULT 2 CHECK (rounding_decimals BETWEEN 0 AND 4),
  gpa_scale NUMERIC(4, 2) NOT NULL DEFAULT 5.00 CHECK (gpa_scale > 0),
  description TEXT,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_grading_scales_code_lower ON grading_scales (LOWER(code));
CREATE UNIQUE INDEX IF NOT EXISTS idx_grading_scales_single_default
  ON grading_scales (is_default)
  WHERE is_default = TRUE;

CREATE TABLE IF NOT EXISTS grading_scale_bands (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scale_id UUID NOT NULL REFERENCES grading_scales(id) ON DELETE CASCADE,
  grade_label TEXT NOT NULL,
  min_percent NUMERIC(6, 2) NOT NULL CHECK (min_percent >= 0 AND min_percent <= 100),
  max_percent NUMERIC(6, 2) NOT NULL CHECK (max_percent >= 0 AND max_percent <= 100),
  grade_point NUMERIC(4, 2) NOT NULL CHECK (grade_point >= 0),
  is_pass BOOLEAN NOT NULL DEFAULT TRUE,
  display_order INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT grading_band_range CHECK (max_percent >= min_percent),
  CONSTRAINT grading_band_label_unique UNIQUE (scale_id, grade_label)
);

-- 3. Configurable examination types.
CREATE TABLE IF NOT EXISTS exam_types (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  code TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_exam_types_code_lower ON exam_types (LOWER(code));

-- 4. Core examinations table.
CREATE TABLE IF NOT EXISTS examinations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  academic_year_id UUID NOT NULL REFERENCES academic_years(id) ON DELETE RESTRICT,
  exam_type_id UUID NOT NULL REFERENCES exam_types(id) ON DELETE RESTRICT,
  grading_scale_id UUID NOT NULL REFERENCES grading_scales(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  code TEXT NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (
    status IN ('draft', 'marks_submitted', 'reviewed', 'published', 'archived')
  ),
  instructions TEXT,
  include_merit_rank BOOLEAN NOT NULL DEFAULT TRUE,
  submitted_at TIMESTAMPTZ,
  submitted_by UUID REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  reviewed_by UUID REFERENCES users(id) ON DELETE SET NULL,
  published_at TIMESTAMPTZ,
  published_by UUID REFERENCES users(id) ON DELETE SET NULL,
  publication_count INTEGER NOT NULL DEFAULT 0,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT examinations_date_order CHECK (end_date >= start_date)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_examinations_code_lower ON examinations (LOWER(code));
CREATE INDEX IF NOT EXISTS idx_examinations_year_status ON examinations (academic_year_id, status);

CREATE TABLE IF NOT EXISTS exam_sections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  examination_id UUID NOT NULL REFERENCES examinations(id) ON DELETE CASCADE,
  class_id UUID NOT NULL REFERENCES school_classes(id) ON DELETE RESTRICT,
  section_id UUID NOT NULL REFERENCES class_sections(id) ON DELETE RESTRICT,
  CONSTRAINT exam_sections_unique UNIQUE (examination_id, section_id)
);

-- 5. Subject-wise examination schedules with conflict protection.
CREATE TABLE IF NOT EXISTS exam_schedules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  examination_id UUID NOT NULL REFERENCES examinations(id) ON DELETE CASCADE,
  class_id UUID NOT NULL REFERENCES school_classes(id) ON DELETE RESTRICT,
  section_id UUID NOT NULL REFERENCES class_sections(id) ON DELETE RESTRICT,
  subject_id UUID NOT NULL REFERENCES subjects(id) ON DELETE RESTRICT,
  exam_date DATE NOT NULL,
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  room TEXT NOT NULL,
  invigilator_staff_id UUID REFERENCES staff_members(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  notes TEXT,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT exam_schedules_time_order CHECK (end_time > start_time)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_exam_schedules_unique_subject
  ON exam_schedules (examination_id, section_id, subject_id)
  WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_exam_schedules_date_lookup
  ON exam_schedules (exam_date, start_time, end_time)
  WHERE status = 'active';

-- 6. Configurable assessment components (Written, MCQ, Practical, Oral, Assignment, Other).
CREATE TABLE IF NOT EXISTS exam_assessment_components (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  examination_id UUID NOT NULL REFERENCES examinations(id) ON DELETE CASCADE,
  subject_id UUID NOT NULL REFERENCES subjects(id) ON DELETE RESTRICT,
  component_name TEXT NOT NULL,
  component_type TEXT NOT NULL CHECK (
    component_type IN ('written', 'mcq', 'practical', 'oral', 'assignment', 'other')
  ),
  full_marks NUMERIC(6, 2) NOT NULL CHECK (full_marks > 0),
  pass_marks NUMERIC(6, 2) NOT NULL CHECK (pass_marks >= 0),
  weight_percent NUMERIC(5, 2) NOT NULL DEFAULT 100.00 CHECK (weight_percent > 0 AND weight_percent <= 100),
  display_order SMALLINT NOT NULL DEFAULT 0,
  CONSTRAINT exam_component_pass_le_full CHECK (pass_marks <= full_marks),
  CONSTRAINT exam_component_unique_name UNIQUE (examination_id, subject_id, component_name)
);

-- 7. Marks entries and immutable correction history.
CREATE TABLE IF NOT EXISTS exam_marks_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  examination_id UUID NOT NULL REFERENCES examinations(id) ON DELETE RESTRICT,
  section_id UUID NOT NULL REFERENCES class_sections(id) ON DELETE RESTRICT,
  subject_id UUID NOT NULL REFERENCES subjects(id) ON DELETE RESTRICT,
  student_id UUID NOT NULL REFERENCES students(id) ON DELETE RESTRICT,
  component_id UUID NOT NULL REFERENCES exam_assessment_components(id) ON DELETE RESTRICT,
  marks_obtained NUMERIC(6, 2) CHECK (marks_obtained IS NULL OR marks_obtained >= 0),
  entry_status TEXT NOT NULL DEFAULT 'present' CHECK (entry_status IN ('present', 'absent', 'exempted')),
  workflow_status TEXT NOT NULL DEFAULT 'draft' CHECK (workflow_status IN ('draft', 'submitted', 'locked')),
  remarks TEXT,
  entered_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT exam_marks_unique UNIQUE (examination_id, section_id, subject_id, student_id, component_id),
  CONSTRAINT exam_marks_present_requires_value CHECK (
    entry_status <> 'present' OR marks_obtained IS NOT NULL
  )
);

CREATE INDEX IF NOT EXISTS idx_exam_marks_lookup
  ON exam_marks_entries (examination_id, section_id, subject_id);

CREATE TABLE IF NOT EXISTS exam_mark_corrections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  mark_entry_id UUID NOT NULL REFERENCES exam_marks_entries(id) ON DELETE RESTRICT,
  previous_marks NUMERIC(6, 2),
  new_marks NUMERIC(6, 2),
  previous_status TEXT NOT NULL,
  new_status TEXT NOT NULL,
  reason TEXT NOT NULL,
  corrected_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 8. Computed result snapshots & publication audit history.
CREATE TABLE IF NOT EXISTS exam_results (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  examination_id UUID NOT NULL REFERENCES examinations(id) ON DELETE RESTRICT,
  section_id UUID NOT NULL REFERENCES class_sections(id) ON DELETE RESTRICT,
  student_id UUID NOT NULL REFERENCES students(id) ON DELETE RESTRICT,
  total_full_marks NUMERIC(8, 2) NOT NULL,
  total_obtained_marks NUMERIC(8, 2) NOT NULL,
  percentage NUMERIC(6, 2) NOT NULL,
  gpa NUMERIC(4, 2),
  overall_grade TEXT NOT NULL,
  is_passed BOOLEAN NOT NULL,
  merit_rank INTEGER,
  section_rank INTEGER,
  attendance_present_days INTEGER,
  attendance_total_days INTEGER,
  remarks TEXT,
  version_number INTEGER NOT NULL DEFAULT 1,
  calculated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  calculated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  published_at TIMESTAMPTZ,
  CONSTRAINT exam_results_unique UNIQUE (examination_id, student_id)
);

CREATE TABLE IF NOT EXISTS exam_result_subjects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  result_id UUID NOT NULL REFERENCES exam_results(id) ON DELETE CASCADE,
  subject_id UUID NOT NULL REFERENCES subjects(id) ON DELETE RESTRICT,
  full_marks NUMERIC(6, 2) NOT NULL,
  obtained_marks NUMERIC(6, 2) NOT NULL,
  percentage NUMERIC(6, 2) NOT NULL,
  grade_label TEXT NOT NULL,
  grade_point NUMERIC(4, 2) NOT NULL,
  is_passed BOOLEAN NOT NULL,
  is_optional BOOLEAN NOT NULL DEFAULT FALSE,
  entry_summary TEXT NOT NULL,
  component_breakdown JSONB NOT NULL DEFAULT '[]'::jsonb,
  CONSTRAINT exam_result_subjects_unique UNIQUE (result_id, subject_id)
);

CREATE TABLE IF NOT EXISTS exam_publication_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  examination_id UUID NOT NULL REFERENCES examinations(id) ON DELETE RESTRICT,
  version_number INTEGER NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('published', 'republished', 'reviewed', 'marks_submitted')),
  notes TEXT,
  acted_by UUID REFERENCES users(id) ON DELETE SET NULL,
  acted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
