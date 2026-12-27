import type {
  AuditLogRecord,
  AuditSeverity,
  ListAuditLogsQuery,
  PaginatedResponse,
} from '../../shared/schemas/admin.ts';
import { query } from '../db/pool.ts';

interface AuditLogRow {
  id: string;
  event_type: string;
  severity: AuditSeverity;
  target_type: string | null;
  target_id: string | null;
  actor_user_id: string | null;
  actor_name: string | null;
  actor_email: string | null;
  ip_address: string | null;
  user_agent: string | null;
  metadata: Record<string, unknown> | null;
  created_at: Date;
}

function mapAuditRow(row: AuditLogRow): AuditLogRecord {
  return {
    id: row.id,
    eventType: row.event_type,
    severity: row.severity,
    targetType: row.target_type,
    targetId: row.target_id,
    actorUserId: row.actor_user_id,
    actorName: row.actor_name,
    actorEmail: row.actor_email,
    ipAddress: row.ip_address,
    userAgent: row.user_agent,
    metadata: row.metadata ?? {},
    createdAt: row.created_at.toISOString(),
  };
}

export async function listAuditLogs(
  filters: ListAuditLogsQuery,
): Promise<PaginatedResponse<AuditLogRecord>> {
  const conditions: string[] = [];
  const values: unknown[] = [];

  if (filters.search) {
    values.push(`%${filters.search}%`);
    const idx = values.length;
    conditions.push(
      `(a.event_type ILIKE $${idx} OR COALESCE(u.email, '') ILIKE $${idx} OR COALESCE(u.full_name, '') ILIKE $${idx} OR COALESCE(a.target_id, '') ILIKE $${idx})`,
    );
  }
  if (filters.eventType) {
    values.push(filters.eventType);
    conditions.push(`a.event_type = $${values.length}`);
  }
  if (filters.targetType) {
    values.push(filters.targetType);
    conditions.push(`a.target_type = $${values.length}`);
  }
  if (filters.severity !== 'all') {
    values.push(filters.severity);
    conditions.push(`a.severity = $${values.length}`);
  }
  if (filters.fromDate) {
    values.push(filters.fromDate);
    conditions.push(
      /^\d{4}-\d{2}-\d{2}$/.test(filters.fromDate)
        ? `a.created_at >= $${values.length}::date`
        : `a.created_at >= $${values.length}::timestamptz`,
    );
  }
  if (filters.toDate) {
    values.push(filters.toDate);
    conditions.push(
      /^\d{4}-\d{2}-\d{2}$/.test(filters.toDate)
        ? `a.created_at < ($${values.length}::date + INTERVAL '1 day')`
        : `a.created_at <= $${values.length}::timestamptz`,
    );
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const countResult = await query<{ count: string }>(
    `SELECT COUNT(*)::text AS count
     FROM audit_logs a
     LEFT JOIN users u ON u.id = a.actor_user_id
     ${whereClause}`,
    values,
  );
  const totalItems = Number(countResult.rows[0]?.count ?? '0');

  const offset = (filters.page - 1) * filters.pageSize;
  const listValues = [...values, filters.pageSize, offset];
  const limitIndex = values.length + 1;
  const offsetIndex = values.length + 2;

  const rowsResult = await query<AuditLogRow>(
    `SELECT
       a.id,
       a.event_type,
       a.severity,
       a.target_type,
       a.target_id,
       a.actor_user_id,
       u.full_name AS actor_name,
       u.email AS actor_email,
       a.ip_address,
       a.user_agent,
       a.metadata,
       a.created_at
     FROM audit_logs a
     LEFT JOIN users u ON u.id = a.actor_user_id
     ${whereClause}
     ORDER BY a.created_at DESC, a.id DESC
     LIMIT $${limitIndex} OFFSET $${offsetIndex}`,
    listValues,
  );

  return {
    items: rowsResult.rows.map(mapAuditRow),
    pagination: {
      page: filters.page,
      pageSize: filters.pageSize,
      totalItems,
      totalPages: Math.max(1, Math.ceil(totalItems / filters.pageSize)),
    },
  };
}

export async function listAuditEventTypes(): Promise<string[]> {
  const result = await query<{ event_type: string }>(
    `SELECT DISTINCT event_type FROM audit_logs ORDER BY event_type ASC`,
  );
  return result.rows.map((row) => row.event_type);
}
