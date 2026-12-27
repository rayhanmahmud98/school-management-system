import type { PoolClient } from 'pg';
import type {
  AdminUserRecord,
  ListUsersQuery,
  PaginatedResponse,
} from '../../shared/schemas/admin.ts';
import type { UserRole } from '../../shared/schemas/auth.ts';
import { query } from '../db/pool.ts';

interface AdminUserRow {
  id: string;
  email: string;
  full_name: string;
  phone: string | null;
  role: UserRole;
  is_active: boolean;
  must_change_password: boolean;
  active_session_count: string;
  last_login_at: Date | null;
  deactivated_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

const SORT_COLUMN_MAP: Record<ListUsersQuery['sortBy'], string> = {
  createdAt: 'u.created_at',
  fullName: 'u.full_name',
  email: 'u.email',
  role: 'u.role',
  lastLoginAt: 'u.last_login_at',
};

function mapAdminUserRow(row: AdminUserRow): AdminUserRecord {
  return {
    id: row.id,
    email: row.email,
    fullName: row.full_name,
    phone: row.phone,
    role: row.role,
    isActive: row.is_active,
    mustChangePassword: row.must_change_password,
    activeSessionCount: Number(row.active_session_count),
    lastLoginAt: row.last_login_at ? row.last_login_at.toISOString() : null,
    deactivatedAt: row.deactivated_at ? row.deactivated_at.toISOString() : null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export async function listUsers(
  filters: ListUsersQuery,
): Promise<PaginatedResponse<AdminUserRecord>> {
  const conditions: string[] = ['u.deleted_at IS NULL'];
  const values: unknown[] = [];

  if (filters.search) {
    values.push(`%${filters.search}%`);
    conditions.push(`(u.full_name ILIKE $${values.length} OR u.email ILIKE $${values.length})`);
  }
  if (filters.role !== 'all') {
    values.push(filters.role);
    conditions.push(`u.role = $${values.length}`);
  }
  if (filters.status === 'active') {
    conditions.push('u.is_active = TRUE');
  } else if (filters.status === 'inactive') {
    conditions.push('u.is_active = FALSE');
  }

  const whereClause = `WHERE ${conditions.join(' AND ')}`;
  const countResult = await query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM users u ${whereClause}`,
    values,
  );
  const totalItems = Number(countResult.rows[0]?.count ?? '0');

  const sortColumn = SORT_COLUMN_MAP[filters.sortBy] ?? 'u.created_at';
  const sortDirection = filters.sortDir === 'asc' ? 'ASC' : 'DESC';
  const offset = (filters.page - 1) * filters.pageSize;

  const listValues = [...values, filters.pageSize, offset];
  const limitIndex = values.length + 1;
  const offsetIndex = values.length + 2;

  const rowsResult = await query<AdminUserRow>(
    `SELECT
       u.id,
       u.email,
       u.full_name,
       u.phone,
       u.role,
       u.is_active,
       u.must_change_password,
       u.last_login_at,
       u.deactivated_at,
       u.created_at,
       u.updated_at,
       COUNT(s.id) FILTER (WHERE s.expires_at > NOW())::text AS active_session_count
     FROM users u
     LEFT JOIN sessions s ON s.user_id = u.id
     ${whereClause}
     GROUP BY u.id
     ORDER BY ${sortColumn} ${sortDirection} NULLS LAST, u.id ASC
     LIMIT $${limitIndex} OFFSET $${offsetIndex}`,
    listValues,
  );

  return {
    items: rowsResult.rows.map(mapAdminUserRow),
    pagination: {
      page: filters.page,
      pageSize: filters.pageSize,
      totalItems,
      totalPages: Math.max(1, Math.ceil(totalItems / filters.pageSize)),
    },
  };
}

export async function getAdminUserById(userId: string): Promise<AdminUserRecord | null> {
  const result = await query<AdminUserRow>(
    `SELECT
       u.id,
       u.email,
       u.full_name,
       u.phone,
       u.role,
       u.is_active,
       u.must_change_password,
       u.last_login_at,
       u.deactivated_at,
       u.created_at,
       u.updated_at,
       COUNT(s.id) FILTER (WHERE s.expires_at > NOW())::text AS active_session_count
     FROM users u
     LEFT JOIN sessions s ON s.user_id = u.id
     WHERE u.id = $1 AND u.deleted_at IS NULL
     GROUP BY u.id
     LIMIT 1`,
    [userId],
  );
  const row = result.rows[0];
  return row ? mapAdminUserRow(row) : null;
}

export async function countActiveAdmins(client: PoolClient): Promise<number> {
  // Advisory lock prevents concurrent demotion/deactivation of the final active admin.
  await client.query('SELECT pg_advisory_xact_lock(724910385)');
  const result = await client.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count
     FROM users
     WHERE role = 'admin' AND is_active = TRUE AND deleted_at IS NULL`,
  );
  return Number(result.rows[0]?.count ?? '0');
}

export async function createAdminManagedUser(
  client: PoolClient,
  params: {
    fullName: string;
    email: string;
    phone: string | null;
    role: UserRole;
    passwordHash: string;
    mustChangePassword: boolean;
    createdBy: string;
  },
): Promise<AdminUserRecord> {
  const result = await client.query<AdminUserRow>(
    `INSERT INTO users (
       full_name, email, phone, role, password_hash, must_change_password, created_by
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING
       id, email, full_name, phone, role, is_active, must_change_password,
       last_login_at, deactivated_at, created_at, updated_at, '0'::text AS active_session_count`,
    [
      params.fullName,
      params.email,
      params.phone,
      params.role,
      params.passwordHash,
      params.mustChangePassword,
      params.createdBy,
    ],
  );
  const row = result.rows[0];
  if (!row) {
    throw new Error('Failed to insert user record.');
  }
  return mapAdminUserRow(row);
}

export async function updateAdminManagedUser(
  client: PoolClient,
  userId: string,
  params: {
    fullName?: string;
    email?: string;
    phone?: string | null;
    role?: UserRole;
  },
): Promise<AdminUserRecord | null> {
  const setClauses: string[] = ['updated_at = NOW()'];
  const values: unknown[] = [];

  if (params.fullName !== undefined) {
    values.push(params.fullName);
    setClauses.push(`full_name = $${values.length}`);
  }
  if (params.email !== undefined) {
    values.push(params.email);
    setClauses.push(`email = $${values.length}`);
  }
  if (params.phone !== undefined) {
    values.push(params.phone);
    setClauses.push(`phone = $${values.length}`);
  }
  if (params.role !== undefined) {
    values.push(params.role);
    setClauses.push(`role = $${values.length}`);
  }

  values.push(userId);
  const idIndex = values.length;

  const result = await client.query<AdminUserRow>(
    `UPDATE users u
     SET ${setClauses.join(', ')}
     WHERE u.id = $${idIndex} AND u.deleted_at IS NULL
     RETURNING
       u.id, u.email, u.full_name, u.phone, u.role, u.is_active, u.must_change_password,
       u.last_login_at, u.deactivated_at, u.created_at, u.updated_at,
       (SELECT COUNT(*)::text FROM sessions s WHERE s.user_id = u.id AND s.expires_at > NOW()) AS active_session_count`,
    values,
  );
  const row = result.rows[0];
  return row ? mapAdminUserRow(row) : null;
}

export async function setAdminUserActiveStatus(
  client: PoolClient,
  params: { userId: string; isActive: boolean; actorUserId: string },
): Promise<AdminUserRecord | null> {
  const result = await client.query<AdminUserRow>(
    `UPDATE users u
     SET
       is_active = $1,
       deactivated_at = CASE WHEN $1 THEN NULL ELSE NOW() END,
       deactivated_by = CASE WHEN $1 THEN NULL ELSE $2::uuid END,
       updated_at = NOW()
     WHERE u.id = $3 AND u.deleted_at IS NULL
     RETURNING
       u.id, u.email, u.full_name, u.phone, u.role, u.is_active, u.must_change_password,
       u.last_login_at, u.deactivated_at, u.created_at, u.updated_at,
       (SELECT COUNT(*)::text FROM sessions s WHERE s.user_id = u.id AND s.expires_at > NOW()) AS active_session_count`,
    [params.isActive, params.actorUserId, params.userId],
  );
  const row = result.rows[0];
  return row ? mapAdminUserRow(row) : null;
}

export async function resetAdminUserPassword(
  client: PoolClient,
  params: { userId: string; passwordHash: string; mustChangePassword: boolean },
): Promise<boolean> {
  const result = await client.query(
    `UPDATE users
     SET password_hash = $1, must_change_password = $2, updated_at = NOW()
     WHERE id = $3 AND deleted_at IS NULL`,
    [params.passwordHash, params.mustChangePassword, params.userId],
  );
  return (result.rowCount ?? 0) > 0;
}
