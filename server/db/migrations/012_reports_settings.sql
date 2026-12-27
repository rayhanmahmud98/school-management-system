-- Module 11: Reports, Exports & Institutional Settings.
-- Additive, versioned, idempotent migration preserving all prior module data.
-- Note: reports.read and settings.manage already exist from 002_users_rbac_audit.sql.

INSERT INTO permissions (code, module, display_name, description) VALUES
  ('reports.export', 'Reports & Settings', 'Export CSV reports', 'Download formula-safe CSV exports of authorized operational datasets.')
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (role_code, permission_code) VALUES
  ('principal', 'reports.export'),
  ('accountant', 'reports.export')
ON CONFLICT (role_code, permission_code) DO NOTHING;

-- Singleton institutional settings table (single row id = 1).
CREATE TABLE IF NOT EXISTS school_settings (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  school_name TEXT NOT NULL DEFAULT 'School Monitor',
  school_code TEXT,
  tagline TEXT,
  address TEXT,
  phone TEXT,
  email TEXT,
  website TEXT,
  logo_url TEXT,
  timezone TEXT NOT NULL DEFAULT 'UTC',
  currency_code TEXT NOT NULL DEFAULT 'USD',
  currency_symbol TEXT NOT NULL DEFAULT '$',
  date_format TEXT NOT NULL DEFAULT 'YYYY-MM-DD' CHECK (date_format IN ('YYYY-MM-DD', 'DD/MM/YYYY', 'MM/DD/YYYY')),
  allow_multiple_active_academic_years BOOLEAN NOT NULL DEFAULT FALSE,
  report_footer_text TEXT,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO school_settings (id, school_name)
VALUES (1, 'School Monitor')
ON CONFLICT (id) DO NOTHING;

-- Append-only export audit log for compliance tracking.
CREATE TABLE IF NOT EXISTS export_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  dataset TEXT NOT NULL,
  row_count INTEGER NOT NULL CHECK (row_count >= 0),
  actor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  ip_address TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_export_audit_logs_created_at
  ON export_audit_logs (created_at DESC);
