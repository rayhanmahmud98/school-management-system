-- Module 1: Users, Administration, RBAC, and Audit Log enhancements.
-- Additive, idempotent migration preserving all Phase 0 records.

-- 1. Extend users table for lifecycle, security, and soft-preservation metadata.
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS phone TEXT,
  ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS deactivated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS deactivated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_users_role ON users (role);
CREATE INDEX IF NOT EXISTS idx_users_is_active ON users (is_active) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_users_created_at ON users (created_at DESC);

-- 2. Extend audit_logs table for target tracking and severity filtering.
ALTER TABLE audit_logs
  ADD COLUMN IF NOT EXISTS target_type TEXT,
  ADD COLUMN IF NOT EXISTS target_id TEXT,
  ADD COLUMN IF NOT EXISTS severity TEXT NOT NULL DEFAULT 'info';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'audit_logs_severity_check'
  ) THEN
    ALTER TABLE audit_logs
      ADD CONSTRAINT audit_logs_severity_check
      CHECK (severity IN ('info', 'warning', 'critical'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_audit_logs_event_type ON audit_logs (event_type);
CREATE INDEX IF NOT EXISTS idx_audit_logs_severity ON audit_logs (severity);
CREATE INDEX IF NOT EXISTS idx_audit_logs_target ON audit_logs (target_type, target_id);

-- 3. Role catalog, fine-grained permission catalog, and role-permission grants.
CREATE TABLE IF NOT EXISTS roles (
  code TEXT PRIMARY KEY CHECK (
    code IN ('admin', 'principal', 'teacher', 'accountant', 'staff', 'student', 'parent')
  ),
  display_name TEXT NOT NULL,
  description TEXT NOT NULL,
  is_system BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS permissions (
  code TEXT PRIMARY KEY,
  module TEXT NOT NULL,
  display_name TEXT NOT NULL,
  description TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS role_permissions (
  role_code TEXT NOT NULL REFERENCES roles(code) ON DELETE CASCADE,
  permission_code TEXT NOT NULL REFERENCES permissions(code) ON DELETE CASCADE,
  granted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  granted_by UUID REFERENCES users(id) ON DELETE SET NULL,
  PRIMARY KEY (role_code, permission_code)
);

CREATE INDEX IF NOT EXISTS idx_role_permissions_permission ON role_permissions (permission_code);

-- 4. Seed system roles idempotently.
INSERT INTO roles (code, display_name, description, is_system) VALUES
  ('admin', 'Administrator', 'Full system administration, security governance, and RBAC control.', TRUE),
  ('principal', 'Principal', 'Academic and operational oversight across school departments.', TRUE),
  ('teacher', 'Teacher', 'Instructional staff managing assigned classes, attendance, and grading.', TRUE),
  ('accountant', 'Accountant', 'Financial management covering fee structures, invoices, and payments.', TRUE),
  ('staff', 'Staff', 'Non-teaching administrative or operational support personnel.', TRUE),
  ('student', 'Student', 'Enrolled learner with read access to own academic and fee records.', TRUE),
  ('parent', 'Parent / Guardian', 'Guardian with read access to linked student records and notices.', TRUE)
ON CONFLICT (code) DO NOTHING;

-- 5. Seed fine-grained permission catalog idempotently.
INSERT INTO permissions (code, module, display_name, description) VALUES
  -- Administration & Security (Module 1 - active)
  ('users.read', 'Administration', 'View users', 'Browse user directory, account status, and profile details.'),
  ('users.create', 'Administration', 'Create users', 'Create new institutional user accounts and assign roles.'),
  ('users.update', 'Administration', 'Update users', 'Modify user profile details and non-privileged role assignments.'),
  ('users.deactivate', 'Administration', 'Activate / deactivate users', 'Suspend or restore user account access without deleting history.'),
  ('users.reset_password', 'Administration', 'Reset user passwords', 'Set a temporary password and optionally revoke active sessions.'),
  ('roles.read', 'Administration', 'View roles & permissions', 'Inspect role definitions and assigned permission matrix.'),
  ('roles.manage', 'Administration', 'Manage role permissions', 'Modify permission grants for institutional roles.'),
  ('audit.read', 'Audit & Security', 'View audit logs', 'Search and inspect immutable security and administrative audit logs.'),
  ('sessions.revoke_any', 'Audit & Security', 'Manage user sessions', 'View and revoke active sessions across user accounts.'),

  -- Reserved permissions for upcoming School Monitor modules
  ('students.read', 'Students', 'View students', 'Access student directory, profiles, and guardian details.'),
  ('students.write', 'Students', 'Manage students', 'Create admissions, update student profiles, and manage lifecycle.'),
  ('staff.read', 'Staff', 'View teachers & staff', 'Browse teacher and staff records.'),
  ('staff.write', 'Staff', 'Manage teachers & staff', 'Create and update teacher and staff profiles.'),
  ('academics.read', 'Academics', 'View academic structure', 'View academic years, classes, sections, subjects, and routines.'),
  ('academics.write', 'Academics', 'Manage academic structure', 'Configure academic years, classes, sections, subjects, and routines.'),
  ('attendance.read', 'Attendance', 'View attendance', 'View student and staff attendance records.'),
  ('attendance.write', 'Attendance', 'Record attendance', 'Mark and update daily attendance sheets.'),
  ('exams.read', 'Examinations', 'View exams & grades', 'View exam schedules, marks, grades, and report cards.'),
  ('exams.write', 'Examinations', 'Manage exams & marks', 'Create exams, configure grading, and enter or publish marks.'),
  ('finance.read', 'Finance', 'View finance & fees', 'View fee structures, invoices, receipts, and ledgers.'),
  ('finance.write', 'Finance', 'Manage finance & fees', 'Create fee invoices, record payments, and issue receipts.'),
  ('library.read', 'Library', 'View library catalog', 'Browse library books and circulation records.'),
  ('library.write', 'Library', 'Manage library', 'Manage books, borrowing, returns, and fines.'),
  ('transport.read', 'Transport', 'View transport', 'View routes, vehicles, stops, and student assignments.'),
  ('transport.write', 'Transport', 'Manage transport', 'Manage transport routes, vehicles, and assignments.'),
  ('communications.read', 'Communications', 'View announcements', 'Read school announcements, notices, and calendar events.'),
  ('communications.write', 'Communications', 'Manage announcements', 'Publish announcements, notices, and calendar events.'),
  ('reports.read', 'Reports & Settings', 'View reports', 'View and export institutional operational reports.'),
  ('settings.manage', 'Reports & Settings', 'Manage settings', 'Update school profile and system configuration settings.')
ON CONFLICT (code) DO NOTHING;

-- 6. Seed default role-permission grants idempotently.
-- Admin receives every permission.
INSERT INTO role_permissions (role_code, permission_code)
SELECT 'admin', code FROM permissions
ON CONFLICT (role_code, permission_code) DO NOTHING;

-- Principal defaults (oversight + academic/student/staff/report operations).
INSERT INTO role_permissions (role_code, permission_code) VALUES
  ('principal', 'users.read'),
  ('principal', 'roles.read'),
  ('principal', 'audit.read'),
  ('principal', 'sessions.revoke_any'),
  ('principal', 'students.read'),
  ('principal', 'students.write'),
  ('principal', 'staff.read'),
  ('principal', 'staff.write'),
  ('principal', 'academics.read'),
  ('principal', 'academics.write'),
  ('principal', 'attendance.read'),
  ('principal', 'attendance.write'),
  ('principal', 'exams.read'),
  ('principal', 'exams.write'),
  ('principal', 'finance.read'),
  ('principal', 'library.read'),
  ('principal', 'transport.read'),
  ('principal', 'communications.read'),
  ('principal', 'communications.write'),
  ('principal', 'reports.read')
ON CONFLICT (role_code, permission_code) DO NOTHING;

-- Teacher defaults.
INSERT INTO role_permissions (role_code, permission_code) VALUES
  ('teacher', 'students.read'),
  ('teacher', 'academics.read'),
  ('teacher', 'attendance.read'),
  ('teacher', 'attendance.write'),
  ('teacher', 'exams.read'),
  ('teacher', 'exams.write'),
  ('teacher', 'library.read'),
  ('teacher', 'communications.read')
ON CONFLICT (role_code, permission_code) DO NOTHING;

-- Accountant defaults.
INSERT INTO role_permissions (role_code, permission_code) VALUES
  ('accountant', 'students.read'),
  ('accountant', 'finance.read'),
  ('accountant', 'finance.write'),
  ('accountant', 'reports.read'),
  ('accountant', 'communications.read')
ON CONFLICT (role_code, permission_code) DO NOTHING;

-- Staff defaults.
INSERT INTO role_permissions (role_code, permission_code) VALUES
  ('staff', 'students.read'),
  ('staff', 'academics.read'),
  ('staff', 'library.read'),
  ('staff', 'transport.read'),
  ('staff', 'communications.read')
ON CONFLICT (role_code, permission_code) DO NOTHING;

-- Student defaults.
INSERT INTO role_permissions (role_code, permission_code) VALUES
  ('student', 'academics.read'),
  ('student', 'attendance.read'),
  ('student', 'exams.read'),
  ('student', 'library.read'),
  ('student', 'transport.read'),
  ('student', 'communications.read')
ON CONFLICT (role_code, permission_code) DO NOTHING;

-- Parent defaults.
INSERT INTO role_permissions (role_code, permission_code) VALUES
  ('parent', 'students.read'),
  ('parent', 'attendance.read'),
  ('parent', 'exams.read'),
  ('parent', 'finance.read'),
  ('parent', 'transport.read'),
  ('parent', 'communications.read')
ON CONFLICT (role_code, permission_code) DO NOTHING;
