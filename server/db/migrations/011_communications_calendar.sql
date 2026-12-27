-- Module 10: Communication, Announcements, Academic Calendar & Notifications.
-- Additive, versioned, idempotent migration preserving all prior module data.

-- 1. Granular RBAC permissions for Communications.
INSERT INTO permissions (code, module, display_name, description) VALUES
  ('communications.announcements.create', 'Communications', 'Create announcements', 'Create draft announcements and duplicate existing notices.'),
  ('communications.announcements.edit', 'Communications', 'Edit announcements', 'Edit draft announcements and target audiences.'),
  ('communications.announcements.publish', 'Communications', 'Publish announcements', 'Publish announcements immediately and trigger in-app notifications.'),
  ('communications.announcements.schedule', 'Communications', 'Schedule announcements', 'Schedule future publication or cancel scheduled releases.'),
  ('communications.announcements.archive', 'Communications', 'Archive announcements', 'Archive announcements while preserving publication history.'),
  ('communications.calendar.manage', 'Communications', 'Manage academic calendar', 'Create, edit, and archive calendar events, holidays, and deadlines.'),
  ('communications.notifications.manage', 'Communications', 'Administer notifications', 'Manage in-app notifications and dispatch rules.'),
  ('communications.delivery.read', 'Communications', 'View delivery reports', 'Inspect email/SMS queue and delivery tracking logs.')
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (role_code, permission_code)
SELECT role_name, perm_code
FROM (VALUES ('admin'), ('principal')) AS r(role_name)
CROSS JOIN (
  VALUES
    ('communications.read'),
    ('communications.announcements.create'),
    ('communications.announcements.edit'),
    ('communications.announcements.publish'),
    ('communications.announcements.schedule'),
    ('communications.announcements.archive'),
    ('communications.calendar.manage'),
    ('communications.notifications.manage'),
    ('communications.delivery.read')
) AS p(perm_code)
ON CONFLICT (role_code, permission_code) DO NOTHING;

INSERT INTO role_permissions (role_code, permission_code) VALUES
  ('teacher', 'communications.read'),
  ('teacher', 'communications.announcements.create'),
  ('accountant', 'communications.read'),
  ('staff', 'communications.read'),
  ('student', 'communications.read'),
  ('parent', 'communications.read')
ON CONFLICT (role_code, permission_code) DO NOTHING;

-- 2. Announcements & audience targeting.
CREATE TABLE IF NOT EXISTS announcements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'general' CHECK (
    category IN ('general', 'academic', 'examination', 'finance', 'event', 'urgent', 'holiday')
  ),
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (
    priority IN ('low', 'normal', 'high', 'urgent')
  ),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (
    status IN ('draft', 'scheduled', 'published', 'archived')
  ),
  scheduled_for TIMESTAMPTZ,
  published_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  attachments JSONB NOT NULL DEFAULT '[]'::jsonb,
  author_id UUID REFERENCES users(id) ON DELETE SET NULL,
  published_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT announcements_expiry_after_publish CHECK (
    expires_at IS NULL OR published_at IS NULL OR expires_at >= published_at
  )
);

CREATE INDEX IF NOT EXISTS idx_announcements_status_pub ON announcements (status, published_at DESC);

CREATE TABLE IF NOT EXISTS announcement_audiences (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  announcement_id UUID NOT NULL REFERENCES announcements(id) ON DELETE CASCADE,
  audience_type TEXT NOT NULL CHECK (
    audience_type IN ('all_school', 'role', 'academic_year', 'class', 'section')
  ),
  role_code TEXT REFERENCES roles(code) ON DELETE CASCADE,
  academic_year_id UUID REFERENCES academic_years(id) ON DELETE CASCADE,
  class_id UUID REFERENCES school_classes(id) ON DELETE CASCADE,
  section_id UUID REFERENCES class_sections(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_announcement_audiences_ann ON announcement_audiences (announcement_id);

CREATE TABLE IF NOT EXISTS announcement_publication_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  announcement_id UUID NOT NULL REFERENCES announcements(id) ON DELETE RESTRICT,
  action TEXT NOT NULL CHECK (
    action IN ('created', 'edited', 'scheduled', 'cancelled_schedule', 'published', 'archived', 'duplicated')
  ),
  notes TEXT,
  acted_by UUID REFERENCES users(id) ON DELETE SET NULL,
  acted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Academic calendar events (integrates live exam schedules & academic years on read).
CREATE TABLE IF NOT EXISTS academic_calendar_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  description TEXT,
  category TEXT NOT NULL DEFAULT 'event' CHECK (
    category IN ('academic', 'holiday', 'closure', 'exam', 'parent_meeting', 'activity', 'sports', 'deadline', 'event')
  ),
  start_at TIMESTAMPTZ NOT NULL,
  end_at TIMESTAMPTZ NOT NULL,
  is_all_day BOOLEAN NOT NULL DEFAULT FALSE,
  location TEXT,
  academic_year_id UUID REFERENCES academic_years(id) ON DELETE SET NULL,
  class_id UUID REFERENCES school_classes(id) ON DELETE SET NULL,
  section_id UUID REFERENCES class_sections(id) ON DELETE SET NULL,
  audience_scope TEXT NOT NULL DEFAULT 'all_school' CHECK (
    audience_scope IN ('all_school', 'staff_only', 'teachers_only', 'students_parents', 'class_section')
  ),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled', 'archived')),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT calendar_events_end_gte_start CHECK (end_at >= start_at)
);

CREATE INDEX IF NOT EXISTS idx_calendar_events_range ON academic_calendar_events (start_at, end_at) WHERE status = 'active';

-- 4. In-app notifications with deduplication key.
CREATE TABLE IF NOT EXISTS notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  notification_type TEXT NOT NULL CHECK (
    notification_type IN ('announcement', 'calendar_event', 'exam_notice', 'system')
  ),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  reference_type TEXT,
  reference_id TEXT,
  dedupe_key TEXT,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_notifications_dedupe
  ON notifications (user_id, dedupe_key)
  WHERE dedupe_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_notifications_user_unread
  ON notifications (user_id, is_read, created_at DESC);

-- 5. Provider-independent external delivery logs (email / SMS disabled unless configured).
CREATE TABLE IF NOT EXISTS notification_delivery_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  channel TEXT NOT NULL CHECK (channel IN ('email', 'sms')),
  recipient_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  recipient_address TEXT NOT NULL,
  announcement_id UUID REFERENCES announcements(id) ON DELETE SET NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('disabled', 'queued', 'sent', 'delivered', 'failed')),
  provider_name TEXT,
  provider_response TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_delivery_logs_created ON notification_delivery_logs (created_at DESC);
