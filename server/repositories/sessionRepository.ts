import type { PoolClient } from 'pg';
import type { ActiveSessionRecord, AuthenticatedUser, UserRole } from '../../shared/schemas/auth.ts';
import { query } from '../db/pool.ts';

import { getPermissionsForRole } from './rbacRepository.ts';

interface SessionWithUserRow {
  session_id: string;
  token_hash: string;
  expires_at: Date;
  user_id: string;
  email: string;
  full_name: string;
  phone: string | null;
  role: UserRole;
  is_active: boolean;
  must_change_password: boolean;
  user_created_at: Date;
  last_login_at: Date | null;
}

interface SessionListRow {
  id: string;
  user_agent: string | null;
  ip_address: string | null;
  created_at: Date;
  last_seen_at: Date;
  expires_at: Date;
}

export interface ValidatedSession {
  sessionId: string;
  tokenHash: string;
  user: AuthenticatedUser;
}

export async function createSession(
  client: PoolClient,
  params: {
    userId: string;
    tokenHash: string;
    userAgent: string | null;
    ipAddress: string | null;
    expiresAt: Date;
  },
): Promise<string> {
  const result = await client.query<{ id: string }>(
    `INSERT INTO sessions (user_id, token_hash, user_agent, ip_address, expires_at)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id`,
    [params.userId, params.tokenHash, params.userAgent, params.ipAddress, params.expiresAt],
  );
  const row = result.rows[0];
  if (!row) {
    throw new Error('Failed to create session record.');
  }
  return row.id;
}

export async function findActiveSessionByTokenHash(
  tokenHash: string,
): Promise<ValidatedSession | null> {
  const result = await query<SessionWithUserRow>(
    `SELECT
       s.id AS session_id,
       s.token_hash,
       s.expires_at,
       u.id AS user_id,
       u.email,
       u.full_name,
       u.phone,
       u.role,
       u.is_active,
       u.must_change_password,
       u.created_at AS user_created_at,
       u.last_login_at
     FROM sessions s
     INNER JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1
       AND s.expires_at > NOW()
       AND u.is_active = TRUE
       AND u.deleted_at IS NULL
     LIMIT 1`,
    [tokenHash],
  );
  const row = result.rows[0];
  if (!row) {
    return null;
  }

  const permissions = await getPermissionsForRole(row.role);

  return {
    sessionId: row.session_id,
    tokenHash: row.token_hash,
    user: {
      id: row.user_id,
      email: row.email,
      fullName: row.full_name,
      phone: row.phone,
      role: row.role,
      mustChangePassword: row.must_change_password,
      permissions,
      createdAt: row.user_created_at.toISOString(),
      lastLoginAt: row.last_login_at ? row.last_login_at.toISOString() : null,
    },
  };
}

export async function touchSession(sessionId: string): Promise<void> {
  await query('UPDATE sessions SET last_seen_at = NOW() WHERE id = $1', [sessionId]);
}

export async function listUserSessions(
  userId: string,
  currentSessionId: string,
): Promise<ActiveSessionRecord[]> {
  const result = await query<SessionListRow>(
    `SELECT id, user_agent, ip_address, created_at, last_seen_at, expires_at
     FROM sessions
     WHERE user_id = $1 AND expires_at > NOW()
     ORDER BY last_seen_at DESC`,
    [userId],
  );

  return result.rows.map((row) => ({
    id: row.id,
    userAgent: row.user_agent,
    ipAddress: row.ip_address,
    createdAt: row.created_at.toISOString(),
    lastSeenAt: row.last_seen_at.toISOString(),
    expiresAt: row.expires_at.toISOString(),
    isCurrent: row.id === currentSessionId,
  }));
}

export async function deleteSessionByTokenHash(tokenHash: string): Promise<void> {
  await query('DELETE FROM sessions WHERE token_hash = $1', [tokenHash]);
}

export async function deleteSessionForUser(sessionId: string, userId: string): Promise<boolean> {
  const result = await query(
    'DELETE FROM sessions WHERE id = $1 AND user_id = $2',
    [sessionId, userId],
  );
  return (result.rowCount ?? 0) > 0;
}

export async function deleteAllSessionsForUser(userId: string): Promise<number> {
  const result = await query('DELETE FROM sessions WHERE user_id = $1', [userId]);
  return result.rowCount ?? 0;
}
