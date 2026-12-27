-- Module 5: Student and Staff Attendance Management.
-- Additive, versioned, idempotent migration preserving all prior module data.

-- 1. Extend RBAC permission catalog with granular Module 5 attendance permissions.
INSERT INTO permissions (code, module, display_name, description) VALUES
  ('attendance.students.manage', 'Attendance', 'Mark student attendance', 'Record and update daily student attendance sheets by section.'),
  ('attendance.staff.manage', 'Attendance', 'Mark staff attendance', 'Record and update daily teacher and staff attendance logs.'),
  ('attendance.lock', 'Attendance', 'Lock attendance sheets', 'Finalize and lock submitted attendance sheets against further edits.'),
  ('attendance.reports.read', 'Attendance', 'View attendance summaries', 'Inspect aggregated student and staff attendance reports.')
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (role_code, permission_code)
SELECT role_name, perm_code
FROM (VALUES ('admin'), ('principal')) AS r(role_name)
CROSS JOIN (
  VALUES
    ('attendance.read'),
    ('attendance.students.manage'),
    ('attendance.staff.manage'),
    ('attendance.lock'),
    ('attendance.reports.read')
) AS p(perm_code)
ON CONFLICT (role_code, permission_code) DO NOTHING;

INSERT INTO role_permissions (role_code, permission_code) VALUES
  ('teacher', 'attendance.read'),
  ('teacher', 'attendance.students.manage'),
  ('teacher', 'attendance.reports.read')
ON CONFLICT (role_code, permission_code) DO NOTHING;

-- 2. Student daily attendance sessions (one sheet per section per calendar date).
CREATE TABLE IF NOT EXISTS student_attendance_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  academic_year_id UUID NOT NULL REFERENCES academic_years(id) ON DELETE RESTRICT,
  section_id UUID NOT NULL REFERENCES class_sections(id) ON DELETE RESTRICT,
  attendance_date DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'locked')),
  notes TEXT,
  recorded_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT student_attendance_sessions_unique UNIQUE (section_id, attendance_date)
);

CREATE INDEX IF NOT EXISTS idx_student_att_sessions_date
  ON student_attendance_sessions (attendance_date DESC, section_id);

-- 3. Individual student attendance marks belonging to a session.
CREATE TABLE IF NOT EXISTS student_attendance_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID NOT NULL REFERENCES student_attendance_sessions(id) ON DELETE CASCADE,
  student_id UUID NOT NULL REFERENCES students(id) ON DELETE RESTRICT,
  status TEXT NOT NULL CHECK (status IN ('present', 'absent', 'late', 'excused')),
  remarks TEXT,
  CONSTRAINT student_attendance_records_unique UNIQUE (session_id, student_id)
);

CREATE INDEX IF NOT EXISTS idx_student_att_records_student
  ON student_attendance_records (student_id, status);

-- 4. Staff daily attendance ledger (one record per staff member per calendar date).
CREATE TABLE IF NOT EXISTS staff_attendance_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_id UUID NOT NULL REFERENCES staff_members(id) ON DELETE RESTRICT,
  attendance_date DATE NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('present', 'absent', 'late', 'half_day', 'on_leave')),
  check_in_time TIME,
  check_out_time TIME,
  remarks TEXT,
  recorded_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT staff_attendance_records_unique UNIQUE (staff_id, attendance_date),
  CONSTRAINT staff_attendance_time_order CHECK (
    check_in_time IS NULL OR check_out_time IS NULL OR check_out_time >= check_in_time
  )
);

CREATE INDEX IF NOT EXISTS idx_staff_att_date
  ON staff_attendance_records (attendance_date DESC, staff_id);
