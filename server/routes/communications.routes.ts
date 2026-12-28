import { Router, type Request } from 'express';
import { uuidParamsSchema } from '../../shared/schemas/admin.ts';
import {
  createAnnouncementSchema,
  createCalendarEventSchema,
  dispatchExternalSchema,
  scheduleAnnouncementSchema,
  updateAnnouncementSchema,
} from '../../shared/schemas/communications.ts';
import { query, withTransaction } from '../db/pool.ts';
import { AppError } from '../lib/errors.ts';
import { requireAuth, requirePermission } from '../middleware/auth.ts';
import { parseWithZod, validate } from '../middleware/validate.ts';
import {
  createAnnouncement,
  dispatchAnnouncementExternal,
  listAnnouncements,
  listCalendarEvents,
  publishAnnouncement,
} from '../repositories/communicationsRepository.ts';
import { writeAuditLog } from '../repositories/userRepository.ts';
import { getExternalMessagingConfig } from '../services/messagingProvider.ts';

export const communicationsRouter = Router();

communicationsRouter.use(requireAuth);

function getMeta(req: Request) {
  return {
    actorUserId: req.auth!.user.id,
    ipAddress: typeof req.ip === 'string' && req.ip.trim() ? req.ip.trim().slice(0, 128) : null,
    userAgent:
      typeof req.headers['user-agent'] === 'string'
        ? req.headers['user-agent'].trim().slice(0, 512)
        : null,
  };
}

// Provider status (never leaks credentials)
communicationsRouter.get('/providers/status', requirePermission('communications.read'), (_req, res) => {
  res.status(200).json(getExternalMessagingConfig());
});

// Announcements
communicationsRouter.get('/announcements', requirePermission('communications.read'), async (req, res) => {
  const status = typeof req.query.status === 'string' && req.query.status.length > 0 ? req.query.status : undefined;
  const search = typeof req.query.search === 'string' && req.query.search.trim().length > 0 ? req.query.search.trim() : undefined;
  const page = Math.max(1, Number(req.query.page ?? 1) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize ?? 25) || 25));
  const items = await listAnnouncements(
    { id: req.auth!.user.id, role: req.auth!.user.role },
    { status, search, page, pageSize },
  );
  res.status(200).json({ items });
});

communicationsRouter.post(
  '/announcements',
  requirePermission('communications.announcements.create'),
  validate({ body: createAnnouncementSchema }),
  async (req, res) => {
    const id = await createAnnouncement(req.body, getMeta(req));
    res.status(201).json({ id });
  },
);

communicationsRouter.patch(
  '/announcements/:id',
  requirePermission('communications.announcements.edit'),
  validate({ body: updateAnnouncementSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    await withTransaction(async (client) => {
      const cur = await client.query<{ status: string; title: string; content: string; category: string; priority: string }>(
        `SELECT status, title, content, category, priority FROM announcements WHERE id = $1 FOR UPDATE`,
        [id],
      );
      const ex = cur.rows[0];
      if (!ex) throw new AppError(404, 'ANNOUNCEMENT_NOT_FOUND', 'Announcement not found.');
      if (ex.status !== 'draft') {
        throw new AppError(409, 'NOT_A_DRAFT', 'Only draft announcements can be edited directly.');
      }
      await client.query(
        `UPDATE announcements SET title = $2, content = $3, category = $4, priority = $5, updated_at = NOW() WHERE id = $1`,
        [
          id,
          req.body.title ?? ex.title,
          req.body.content ?? ex.content,
          req.body.category ?? ex.category,
          req.body.priority ?? ex.priority,
        ],
      );
      await client.query(
        `INSERT INTO announcement_publication_history (announcement_id, action, notes, acted_by)
         VALUES ($1, 'edited', 'Draft updated', $2)`,
        [id, req.auth!.user.id],
      );
    });
    res.status(200).json({ success: true });
  },
);

communicationsRouter.post(
  '/announcements/:id/publish',
  requirePermission('communications.announcements.publish'),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const result = await publishAnnouncement(id, getMeta(req));
    res.status(200).json(result);
  },
);

communicationsRouter.post(
  '/announcements/:id/schedule',
  requirePermission('communications.announcements.schedule'),
  validate({ body: scheduleAnnouncementSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    await withTransaction(async (client) => {
      const upd = await client.query(
        `UPDATE announcements SET status = 'scheduled', scheduled_for = $2::timestamptz, updated_at = NOW()
         WHERE id = $1 AND status IN ('draft', 'scheduled')`,
        [id, req.body.scheduledFor],
      );
      if ((upd.rowCount ?? 0) === 0) {
        throw new AppError(409, 'CANNOT_SCHEDULE', 'Only draft or scheduled announcements can be scheduled.');
      }
      await client.query(
        `INSERT INTO announcement_publication_history (announcement_id, action, notes, acted_by)
         VALUES ($1, 'scheduled', $2, $3)`,
        [id, `Scheduled for ${req.body.scheduledFor}`, req.auth!.user.id],
      );
    });
    res.status(200).json({ success: true });
  },
);

communicationsRouter.post(
  '/announcements/:id/cancel-schedule',
  requirePermission('communications.announcements.schedule'),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    await withTransaction(async (client) => {
      const upd = await client.query(
        `UPDATE announcements SET status = 'draft', scheduled_for = NULL, updated_at = NOW()
         WHERE id = $1 AND status = 'scheduled'`,
        [id],
      );
      if ((upd.rowCount ?? 0) === 0) {
        throw new AppError(409, 'NOT_SCHEDULED', 'Only scheduled announcements can have their schedule cancelled.');
      }
      await client.query(
        `INSERT INTO announcement_publication_history (announcement_id, action, notes, acted_by)
         VALUES ($1, 'cancelled_schedule', 'Scheduled publication cancelled; returned to draft', $2)`,
        [id, req.auth!.user.id],
      );
    });
    res.status(200).json({ success: true });
  },
);

communicationsRouter.post(
  '/announcements/:id/duplicate',
  requirePermission('communications.announcements.create'),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const meta = getMeta(req);
    const role = req.auth!.user.role;
    const isSchoolAdmin = role === 'admin' || role === 'principal';
    const newId = await withTransaction(async (client) => {
      const srcRes = await client.query<{
        title: string;
        content: string;
        category: string;
        priority: string;
        status: string;
        author_id: string | null;
      }>(`SELECT title, content, category, priority, status, author_id FROM announcements WHERE id = $1`, [id]);
      const src = srcRes.rows[0];
      if (!src) throw new AppError(404, 'ANNOUNCEMENT_NOT_FOUND', 'Announcement not found.');
      if (!isSchoolAdmin && src.author_id !== meta.actorUserId && src.status !== 'published') {
        throw new AppError(403, 'FORBIDDEN', 'You can only duplicate your own drafts or published announcements.');
      }

      const ins = await client.query<{ id: string }>(
        `INSERT INTO announcements (title, content, category, priority, status, author_id)
         VALUES ($1, $2, $3, $4, 'draft', $5) RETURNING id`,
        [`${src.title} (Copy)`.slice(0, 160), src.content, src.category, src.priority, meta.actorUserId],
      );
      const createdId = ins.rows[0]!.id;

      await client.query(
        `INSERT INTO announcement_audiences (announcement_id, audience_type, role_code, academic_year_id, class_id, section_id)
         SELECT $1, audience_type, role_code, academic_year_id, class_id, section_id
         FROM announcement_audiences WHERE announcement_id = $2`,
        [createdId, id],
      );
      await client.query(
        `INSERT INTO announcement_publication_history (announcement_id, action, notes, acted_by)
         VALUES ($1, 'duplicated', $2, $3)`,
        [createdId, `Duplicated from announcement ${id}`, meta.actorUserId],
      );
      await writeAuditLog(client, {
        actorUserId: meta.actorUserId,
        eventType: 'announcement_duplicated',
        targetType: 'announcement',
        targetId: createdId,
        severity: 'info',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { sourceAnnouncementId: id },
      });
      return createdId;
    });
    res.status(201).json({ id: newId });
  },
);

communicationsRouter.get(
  '/announcements/:id/history',
  requirePermission('communications.announcements.create'),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const role = req.auth!.user.role;
    const isSchoolAdmin = role === 'admin' || role === 'principal';
    const annRes = await query<{ author_id: string | null }>(
      `SELECT author_id FROM announcements WHERE id = $1`,
      [id],
    );
    const ann = annRes.rows[0];
    if (!ann) throw new AppError(404, 'ANNOUNCEMENT_NOT_FOUND', 'Announcement not found.');
    if (!isSchoolAdmin && ann.author_id !== req.auth!.user.id) {
      throw new AppError(403, 'FORBIDDEN', 'You can only view publication history for announcements you authored.');
    }
    const rows = await query(
      `SELECT h.id, h.action, h.notes, h.acted_at, u.full_name AS acted_by_name
       FROM announcement_publication_history h
       LEFT JOIN users u ON u.id = h.acted_by
       WHERE h.announcement_id = $1
       ORDER BY h.acted_at DESC`,
      [id],
    );
    res.status(200).json({ items: rows.rows });
  },
);

communicationsRouter.post(
  '/announcements/:id/archive',
  requirePermission('communications.announcements.archive'),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    await withTransaction(async (client) => {
      const upd = await client.query(
        `UPDATE announcements SET status = 'archived', updated_at = NOW() WHERE id = $1`,
        [id],
      );
      if ((upd.rowCount ?? 0) === 0) throw new AppError(404, 'ANNOUNCEMENT_NOT_FOUND', 'Announcement not found.');
      await client.query(
        `INSERT INTO announcement_publication_history (announcement_id, action, notes, acted_by)
         VALUES ($1, 'archived', 'Archived', $2)`,
        [id, req.auth!.user.id],
      );
    });
    res.status(200).json({ success: true });
  },
);

communicationsRouter.post(
  '/announcements/:id/dispatch',
  requirePermission('communications.notifications.manage'),
  validate({ body: dispatchExternalSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const result = await dispatchAnnouncementExternal(id, req.body.channel, getMeta(req));
    res.status(200).json(result);
  },
);

// Academic Calendar (merges manual events + exam schedules + academic years)
communicationsRouter.get('/calendar', requirePermission('communications.read'), async (req, res) => {
  const items = await listCalendarEvents({ id: req.auth!.user.id, role: req.auth!.user.role });
  res.status(200).json({ items });
});

communicationsRouter.post(
  '/calendar',
  requirePermission('communications.calendar.manage'),
  validate({ body: createCalendarEventSchema }),
  async (req, res) => {
    const ins = await query<{ id: string }>(
      `INSERT INTO academic_calendar_events (
         title, description, category, start_at, end_at, is_all_day, location,
         academic_year_id, class_id, section_id, audience_scope, created_by
       ) VALUES ($1,$2,$3,$4::timestamptz,$5::timestamptz,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
      [
        req.body.title,
        req.body.description,
        req.body.category,
        req.body.startAt,
        req.body.endAt,
        req.body.isAllDay,
        req.body.location,
        req.body.academicYearId,
        req.body.classId,
        req.body.sectionId,
        req.body.audienceScope,
        req.auth!.user.id,
      ],
    );
    res.status(201).json({ id: ins.rows[0]!.id });
  },
);

// In-app Notifications (strictly scoped to req.auth.user.id)
communicationsRouter.get('/notifications', requireAuth, async (req, res) => {
  const [itemsRes, unreadRes] = await Promise.all([
    query(
      `SELECT id, notification_type, title, body, reference_type, reference_id, is_read, read_at, created_at
       FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`,
      [req.auth!.user.id],
    ),
    query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt FROM notifications WHERE user_id = $1 AND is_read = FALSE`,
      [req.auth!.user.id],
    ),
  ]);
  res.status(200).json({ unreadCount: unreadRes.rows[0]?.cnt ?? 0, items: itemsRes.rows });
});

communicationsRouter.post('/notifications/:id/read', requireAuth, async (req, res) => {
  const { id } = parseWithZod(uuidParamsSchema, req.params);
  await query(
    `UPDATE notifications SET is_read = TRUE, read_at = COALESCE(read_at, NOW()) WHERE id = $1 AND user_id = $2`,
    [id, req.auth!.user.id],
  );
  res.status(200).json({ success: true });
});

communicationsRouter.post('/notifications/read-all', requireAuth, async (req, res) => {
  await query(
    `UPDATE notifications SET is_read = TRUE, read_at = COALESCE(read_at, NOW()) WHERE user_id = $1 AND is_read = FALSE`,
    [req.auth!.user.id],
  );
  res.status(200).json({ success: true });
});

// Delivery logs (read-only audit view)
communicationsRouter.get('/delivery-logs', requirePermission('communications.delivery.read'), async (_req, res) => {
  const rows = await query(
    `SELECT id, channel, recipient_address, status, provider_name, provider_response, created_at
     FROM notification_delivery_logs ORDER BY created_at DESC LIMIT 100`,
  );
  res.status(200).json({ items: rows.rows });
});
