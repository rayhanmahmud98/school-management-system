import type { PoolClient } from 'pg';
import type { AuditSeverity } from '../../shared/schemas/admin.ts';
import type { AuthenticatedUser, UserRole } from '../../shared/schemas/auth.ts';
import { query } from '../db/pool.ts';
import { getPermissionsForRole } from './rbacRepository.ts';

interface UserRow {
  id: string;
  email: string;
  full_name: string;
  phone: string | null;
  password_hash: string;
  role: UserRole;
  is_active: boolean;
  must_change_password: boolean;
  last_login_at: Date | null;
  created_at: Date;
}

export interface UserWithSecret extends AuthenticatedUser {
  passwordHash: string;
  isActive: boolean;
}

function mapUserRow(row: UserRow, permissions: string[]): AuthenticatedUser {
  return {
    id: row.id,
    email: row.email,
    fullName: row.full_name,
    phone: row.phone,
    role: row.role,
    mustChangePassword: row.must_change_password,
    permissions,
    createdAt: row.created_at.toISOString(),
    lastLoginAt: row.last_login_at ? row.last_login_at.toISOString() : null,
  };
}

export async function countUsers(): Promise<number> {
  const result = await query<{ count: string }>(
    'SELECT COUNT(*)::text AS count FROM users WHERE deleted_at IS NULL',
  );
  return Number(result.rows[0]?.count ?? '0');
}

export async function findUserByEmail(email: string): Promise<UserWithSecret | null> {
  const result = await query<UserRow>(
    `SELECT id, email, full_name, phone, password_hash, role, is_active, must_change_password, last_login_at, created_at
     FROM users
     WHERE LOWER(email) = LOWER($1) AND deleted_at IS NULL
     LIMIT 1`,
    [email],
  );
  const row = result.rows[0];
  if (!row) {
    return null;
  }
  const permissions = await getPermissionsForRole(row.role);
  return {
    ...mapUserRow(row, permissions),
    passwordHash: row.password_hash,
    isActive: row.is_active,
  };
}

export async function findUserPasswordHashById(userId: string): Promise<string | null> {
  const result = await query<{ password_hash: string }>(
    'SELECT password_hash FROM users WHERE id = $1 AND deleted_at IS NULL LIMIT 1',
    [userId],
  );
  return result.rows[0]?.password_hash ?? null;
}

export async function createBootstrapAdmin(
  client: PoolClient,
  params: { email: string; fullName: string; passwordHash: string },
): Promise<AuthenticatedUser | null> {
  // Transaction-scoped advisory lock prevents concurrent bootstrap races.
  await client.query('SELECT pg_advisory_xact_lock(724910384)');
  const countResult = await client.query<{ count: string }>(
    'SELECT COUNT(*)::text AS count FROM users WHERE deleted_at IS NULL',
  );
  const existingCount = Number(countResult.rows[0]?.count ?? '0');
  if (existingCount > 0) {
    return null;
  }

  const insertResult = await client.query<UserRow>(
    `INSERT INTO users (email, full_name, password_hash, role, last_login_at)
     VALUES ($1, $2, $3, 'admin', NOW())
     RETURNING id, email, full_name, phone, password_hash, role, is_active, must_change_password, last_login_at, created_at`,
    [params.email, params.fullName, params.passwordHash],
  );
  const row = insertResult.rows[0];
  if (!row) {
    return null;
  }
  const permsResult = await client.query<{ permission_code: string }>(
    `SELECT permission_code FROM role_permissions WHERE role_code = 'admin' ORDER BY permission_code ASC`,
  );
  return mapUserRow(
    row,
    permsResult.rows.map((p) => p.permission_code),
  );
}

export async function recordUserLogin(client: PoolClient, userId: string): Promise<Date> {
  const result = await client.query<{ last_login_at: Date }>(
    `UPDATE users
     SET last_login_at = NOW(), updated_at = NOW()
     WHERE id = $1
     RETURNING last_login_at`,
    [userId],
  );
  return result.rows[0]?.last_login_at ?? new Date();
}

export async function writeAuditLog(
  client: PoolClient | null,
  params: {
    actorUserId: string | null;
    eventType: string;
    ipAddress: string | null;
    userAgent: string | null;
    targetType?: string | null;
    targetId?: string | null;
    severity?: AuditSeverity;
    metadata?: Record<string, unknown>;
  },
): Promise<void> {
  const sql = `INSERT INTO audit_logs (
                 actor_user_id, event_type, target_type, target_id, severity, ip_address, user_agent, metadata
               )
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`;
  const values = [
    params.actorUserId,
    params.eventType,
    params.targetType ?? null,
    params.targetId ?? null,
    params.severity ?? 'info',
    params.ipAddress,
    params.userAgent,
    JSON.stringify(params.metadata ?? {}),
  ];
  if (client) {
    await client.query(sql, values);
  } else {
    await query(sql, values);
  }
}
