import type { PoolClient } from 'pg';
import { query, withTransaction } from '../db/pool.ts';
import { AppError } from '../lib/errors.ts';
import { dispatchExternalMessage } from '../services/messagingProvider.ts';
import { writeAuditLog } from './userRepository.ts';

export interface CommMeta {
  actorUserId: string;
  ipAddress: string | null;
  userAgent: string | null;
}

/**
 * Backend-enforced announcement audience visibility predicate.
 * Admin/principal can inspect all announcements; all other roles only see published announcements targeted to them.
 */
function buildAnnouncementVisibilityClause(
  role: string,
  userIdParamIdx: number,
  roleParamIdx: number,
): string {
  if (role === 'admin' || role === 'principal') {
    return 'TRUE';
  }
  if (role === 'student') {
    return `a.status = 'published' AND (a.expires_at IS NULL OR a.expires_at >= NOW()) AND EXISTS (
      SELECT 1 FROM announcement_audiences aud
      WHERE aud.announcement_id = a.id AND (
        aud.audience_type = 'all_school'
        OR (aud.audience_type = 'role' AND aud.role_code = $${roleParamIdx})
        OR EXISTS (
          SELECT 1 FROM students st
          INNER JOIN student_enrollments e ON e.student_id = st.id AND e.is_current = TRUE
          INNER JOIN class_sections sec ON sec.id = e.section_id
          WHERE st.user_id = $${userIdParamIdx} AND (
            (aud.audience_type = 'academic_year' AND aud.academic_year_id = sec.academic_year_id)
            OR (aud.audience_type = 'class' AND aud.class_id = sec.class_id)
            OR (aud.audience_type = 'section' AND aud.section_id = sec.id)
          )
        )
      )
    )`;
  }
  if (role === 'parent') {
    return `a.status = 'published' AND (a.expires_at IS NULL OR a.expires_at >= NOW()) AND EXISTS (
      SELECT 1 FROM announcement_audiences aud
      WHERE aud.announcement_id = a.id AND (
        aud.audience_type = 'all_school'
        OR (aud.audience_type = 'role' AND aud.role_code = $${roleParamIdx})
        OR EXISTS (
          SELECT 1 FROM guardians g
          INNER JOIN student_guardians sg ON sg.guardian_id = g.id
          INNER JOIN student_enrollments e ON e.student_id = sg.student_id AND e.is_current = TRUE
          INNER JOIN class_sections sec ON sec.id = e.section_id
          WHERE g.user_id = $${userIdParamIdx} AND (
            (aud.audience_type = 'academic_year' AND aud.academic_year_id = sec.academic_year_id)
            OR (aud.audience_type = 'class' AND aud.class_id = sec.class_id)
            OR (aud.audience_type = 'section' AND aud.section_id = sec.id)
          )
        )
      )
    )`;
  }
  return `a.status = 'published' AND (a.expires_at IS NULL OR a.expires_at >= NOW()) AND EXISTS (
    SELECT 1 FROM announcement_audiences aud
    WHERE aud.announcement_id = a.id AND (
      aud.audience_type = 'all_school'
      OR (aud.audience_type = 'role' AND aud.role_code = $${roleParamIdx})
    )
  )`;
}

async function resolveTargetUserIds(client: PoolClient, announcementId: string): Promise<string[]> {
  const res = await client.query<{ id: string }>(
    `SELECT DISTINCT u.id
     FROM users u
     WHERE u.is_active = TRUE AND u.deleted_at IS NULL AND EXISTS (
       SELECT 1 FROM announcement_audiences aud
       WHERE aud.announcement_id = $1 AND (
         aud.audience_type = 'all_school'
         OR (aud.audience_type = 'role' AND aud.role_code = u.role)
         OR (u.role = 'student' AND EXISTS (
           SELECT 1 FROM students st
           INNER JOIN student_enrollments e ON e.student_id = st.id AND e.is_current = TRUE
           INNER JOIN class_sections sec ON sec.id = e.section_id
           WHERE st.user_id = u.id AND (
             (aud.audience_type = 'academic_year' AND aud.academic_year_id = sec.academic_year_id)
             OR (aud.audience_type = 'class' AND aud.class_id = sec.class_id)
             OR (aud.audience_type = 'section' AND aud.section_id = sec.id)
           )
         ))
         OR (u.role = 'parent' AND EXISTS (
           SELECT 1 FROM guardians g
           INNER JOIN student_guardians sg ON sg.guardian_id = g.id
           INNER JOIN student_enrollments e ON e.student_id = sg.student_id AND e.is_current = TRUE
           INNER JOIN class_sections sec ON sec.id = e.section_id
           WHERE g.user_id = u.id AND (
             (aud.audience_type = 'academic_year' AND aud.academic_year_id = sec.academic_year_id)
             OR (aud.audience_type = 'class' AND aud.class_id = sec.class_id)
             OR (aud.audience_type = 'section' AND aud.section_id = sec.id)
           )
         ))
       )
     )`,
    [announcementId],
  );
  return res.rows.map((r) => r.id);
}

export async function listAnnouncements(
  actor: { id: string; role: string },
  filters: { status?: string; search?: string; page: number; pageSize: number },
) {
  const params: unknown[] = [actor.id, actor.role];
  const clauses: string[] = [buildAnnouncementVisibilityClause(actor.role, 1, 2)];

  if (filters.status && (actor.role === 'admin' || actor.role === 'principal')) {
    params.push(filters.status);
    clauses.push(`a.status = $${params.length}`);
  }
  if (filters.search) {
    params.push(`%${filters.search}%`);
    clauses.push(`(a.title ILIKE $${params.length} OR a.content ILIKE $${params.length})`);
  }

  const whereSql = `WHERE ${clauses.join(' AND ')}`;
  const limitParam = params.length + 1;
  const offsetParam = params.length + 2;

  const rows = await query(
    `SELECT a.id, a.title, a.content, a.category, a.priority, a.status,
            a.scheduled_for, a.published_at, a.expires_at, a.created_at,
            u.full_name AS author_name,
            COALESCE(
              (SELECT json_agg(json_build_object(
                'audienceType', aud.audience_type, 'roleCode', aud.role_code,
                'academicYearId', aud.academic_year_id, 'classId', aud.class_id, 'sectionId', aud.section_id
              )) FROM announcement_audiences aud WHERE aud.announcement_id = a.id),
              '[]'::json
            ) AS audiences
     FROM announcements a
     LEFT JOIN users u ON u.id = a.author_id
     ${whereSql}
     ORDER BY COALESCE(a.published_at, a.created_at) DESC
     LIMIT $${limitParam} OFFSET $${offsetParam}`,
    [...params, filters.pageSize, (filters.page - 1) * filters.pageSize],
  );
  return rows.rows;
}

export async function createAnnouncement(
  input: {
    title: string;
    content: string;
    category: string;
    priority: string;
    expiresAt: string | null;
    audiences: Array<{
      audienceType: string;
      roleCode?: string | null;
      academicYearId?: string | null;
      classId?: string | null;
      sectionId?: string | null;
    }>;
  },
  meta: CommMeta,
) {
  return withTransaction(async (client) => {
    const ins = await client.query<{ id: string }>(
      `INSERT INTO announcements (title, content, category, priority, status, expires_at, author_id)
       VALUES ($1, $2, $3, $4, 'draft', $5::timestamptz, $6) RETURNING id`,
      [input.title, input.content, input.category, input.priority, input.expiresAt, meta.actorUserId],
    );
    const id = ins.rows[0]!.id;
    for (const aud of input.audiences) {
      await client.query(
        `INSERT INTO announcement_audiences (announcement_id, audience_type, role_code, academic_year_id, class_id, section_id)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [id, aud.audienceType, aud.roleCode ?? null, aud.academicYearId ?? null, aud.classId ?? null, aud.sectionId ?? null],
      );
    }
    await client.query(
      `INSERT INTO announcement_publication_history (announcement_id, action, notes, acted_by)
       VALUES ($1, 'created', 'Draft created', $2)`,
      [id, meta.actorUserId],
    );
    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'announcement_created',
      targetType: 'announcement',
      targetId: id,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { title: input.title, category: input.category },
    });
    return id;
  });
}

export async function publishAnnouncement(id: string, meta: CommMeta) {
  return withTransaction(async (client) => {
    const curRes = await client.query<{ title: string; content: string; status: string }>(
      `SELECT title, content, status FROM announcements WHERE id = $1 FOR UPDATE`,
      [id],
    );
    const ann = curRes.rows[0];
    if (!ann) throw new AppError(404, 'ANNOUNCEMENT_NOT_FOUND', 'Announcement not found.');
    if (ann.status === 'archived') {
      throw new AppError(409, 'ANNOUNCEMENT_ARCHIVED', 'Archived announcements cannot be published.');
    }

    await client.query(
      `UPDATE announcements
       SET status = 'published', published_at = COALESCE(published_at, NOW()),
           published_by = $2, scheduled_for = NULL, updated_at = NOW()
       WHERE id = $1`,
      [id, meta.actorUserId],
    );

    const userIds = await resolveTargetUserIds(client, id);
    const dedupeKey = `announcement:${id}`;
    for (const userId of userIds) {
      await client.query(
        `INSERT INTO notifications (user_id, notification_type, title, body, reference_type, reference_id, dedupe_key)
         VALUES ($1, 'announcement', $2, $3, 'announcement', $4, $5)
         ON CONFLICT (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING`,
        [userId, ann.title, ann.content.slice(0, 220), id, dedupeKey],
      );
    }

    await client.query(
      `INSERT INTO announcement_publication_history (announcement_id, action, notes, acted_by)
       VALUES ($1, 'published', $2, $3)`,
      [id, `Published to ${userIds.length} recipient(s)`, meta.actorUserId],
    );

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'announcement_published',
      targetType: 'announcement',
      targetId: id,
      severity: 'warning',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { recipientCount: userIds.length },
    });

    return { recipientCount: userIds.length };
  });
}

export async function dispatchAnnouncementExternal(
  announcementId: string,
  channel: 'email' | 'sms',
  meta: CommMeta,
) {
  const annRes = await query<{ title: string; content: string; status: string }>(
    `SELECT title, content, status FROM announcements WHERE id = $1`,
    [announcementId],
  );
  const ann = annRes.rows[0];
  if (!ann || ann.status !== 'published') {
    throw new AppError(400, 'NOT_PUBLISHED', 'Publish announcement before dispatching external notifications.');
  }
  const idempotencyKey = `${channel}:announcement:${announcementId}`;
  const existingLog = await query<{ status: string; provider_name: string | null; provider_response: string | null }>(
    `SELECT status, provider_name, provider_response
     FROM notification_delivery_logs
     WHERE idempotency_key = $1
     LIMIT 1`,
    [idempotencyKey],
  );
  if (existingLog.rows[0]) {
    return {
      status: existingLog.rows[0].status,
      providerName: existingLog.rows[0].provider_name ?? 'cached',
      providerResponse: existingLog.rows[0].provider_response ?? 'Already dispatched',
    };
  }

  // Execute external I/O outside any open database transaction to avoid holding pool connections/locks.
  const result = await dispatchExternalMessage({
    channel,
    recipientAddress: 'audience-broadcast',
    subject: ann.title,
    body: ann.content.slice(0, 500),
    idempotencyKey,
  });

  await withTransaction(async (client) => {
    await client.query(
      `INSERT INTO notification_delivery_logs (
         channel, recipient_address, announcement_id, idempotency_key, status, provider_name, provider_response
       ) VALUES ($1, 'audience-broadcast', $2, $3, $4, $5, $6)
       ON CONFLICT (idempotency_key) DO NOTHING`,
      [channel, announcementId, idempotencyKey, result.status, result.providerName, result.providerResponse],
    );

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: `external_${channel}_dispatch_attempted`,
      targetType: 'announcement',
      targetId: announcementId,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { status: result.status },
    });
  });

  return result;
}

export async function listCalendarEvents(actor: { id: string; role: string }) {
  const scopeFilter =
    actor.role === 'admin' || actor.role === 'principal'
      ? ''
      : actor.role === 'teacher'
        ? `AND e.audience_scope IN ('all_school', 'staff_only', 'teachers_only')`
        : actor.role === 'staff' || actor.role === 'accountant'
          ? `AND e.audience_scope IN ('all_school', 'staff_only')`
          : `AND e.audience_scope IN ('all_school', 'students_parents')`;

  const [eventsRes, examDatesRes, yearsRes] = await Promise.all([
    query(
      `SELECT e.id, e.title, e.description, e.category, e.start_at, e.end_at,
              e.is_all_day, e.location, e.audience_scope, 'calendar_event' AS source
       FROM academic_calendar_events e
       WHERE e.status = 'active' ${scopeFilter}
       ORDER BY e.start_at ASC LIMIT 200`,
    ),
    query(
      `SELECT e.id, e.name AS title, 'Examination window' AS description, 'exam' AS category,
              e.start_date::timestamptz AS start_at, e.end_date::timestamptz AS end_at,
              TRUE AS is_all_day, NULL AS location, 'all_school' AS audience_scope, 'examination' AS source
       FROM examinations e
       WHERE ${actor.role === 'student' || actor.role === 'parent' ? `e.status = 'published'` : `e.status <> 'archived'`}
       ORDER BY e.start_date ASC LIMIT 50`,
    ),
    query(
      `SELECT id, name || ' (Academic Year)' AS title, code AS description, 'academic' AS category,
              start_date::timestamptz AS start_at, end_date::timestamptz AS end_at,
              TRUE AS is_all_day, NULL AS location, 'all_school' AS audience_scope, 'academic_year' AS source
       FROM academic_years WHERE status <> 'archived' ORDER BY start_date ASC LIMIT 10`,
    ),
  ]);

  return [...eventsRes.rows, ...examDatesRes.rows, ...yearsRes.rows];
}
