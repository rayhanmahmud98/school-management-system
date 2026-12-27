import type { PoolClient } from 'pg';
import type { PermissionDefinition, RoleWithPermissions } from '../../shared/schemas/admin.ts';
import type { UserRole } from '../../shared/schemas/auth.ts';
import { query } from '../db/pool.ts';

interface RoleRow {
  code: UserRole;
  display_name: string;
  description: string;
  is_system: boolean;
  user_count: string;
}

interface PermissionRow {
  code: string;
  module: string;
  display_name: string;
  description: string;
}

interface RolePermissionRow {
  role_code: UserRole;
  permission_code: string;
}

export async function getPermissionsForRole(roleCode: UserRole): Promise<string[]> {
  const result = await query<{ permission_code: string }>(
    `SELECT permission_code
     FROM role_permissions
     WHERE role_code = $1
     ORDER BY permission_code ASC`,
    [roleCode],
  );
  return result.rows.map((row) => row.permission_code);
}

export async function listPermissions(): Promise<PermissionDefinition[]> {
  const result = await query<PermissionRow>(
    `SELECT code, module, display_name, description
     FROM permissions
     ORDER BY module ASC, code ASC`,
  );
  return result.rows.map((row) => ({
    code: row.code,
    module: row.module,
    displayName: row.display_name,
    description: row.description,
  }));
}

export async function listRolesWithPermissions(): Promise<RoleWithPermissions[]> {
  const [rolesResult, grantsResult] = await Promise.all([
    query<RoleRow>(
      `SELECT
         r.code,
         r.display_name,
         r.description,
         r.is_system,
         COUNT(u.id)::text AS user_count
       FROM roles r
       LEFT JOIN users u ON u.role = r.code AND u.deleted_at IS NULL
       GROUP BY r.code, r.display_name, r.description, r.is_system
       ORDER BY
         CASE r.code
           WHEN 'admin' THEN 1
           WHEN 'principal' THEN 2
           WHEN 'teacher' THEN 3
           WHEN 'accountant' THEN 4
           WHEN 'staff' THEN 5
           WHEN 'student' THEN 6
           WHEN 'parent' THEN 7
           ELSE 99
         END`,
    ),
    query<RolePermissionRow>(
      `SELECT role_code, permission_code
       FROM role_permissions
       ORDER BY role_code ASC, permission_code ASC`,
    ),
  ]);

  const grantsMap = new Map<UserRole, string[]>();
  for (const grant of grantsResult.rows) {
    const existing = grantsMap.get(grant.role_code);
    if (existing) {
      existing.push(grant.permission_code);
    } else {
      grantsMap.set(grant.role_code, [grant.permission_code]);
    }
  }

  return rolesResult.rows.map((row) => ({
    code: row.code,
    displayName: row.display_name,
    description: row.description,
    isSystem: row.is_system,
    userCount: Number(row.user_count),
    permissionCodes: grantsMap.get(row.code) ?? [],
  }));
}

export async function replaceRolePermissions(
  client: PoolClient,
  params: { roleCode: UserRole; permissionCodes: string[]; grantedBy: string },
): Promise<string[]> {
  // Validate that every supplied permission code exists in the catalog.
  if (params.permissionCodes.length > 0) {
    const checkResult = await client.query<{ code: string }>(
      `SELECT code FROM permissions WHERE code = ANY($1::text[])`,
      [params.permissionCodes],
    );
    const validSet = new Set(checkResult.rows.map((row) => row.code));
    const unknown = params.permissionCodes.filter((code) => !validSet.has(code));
    if (unknown.length > 0) {
      throw new Error(`UNKNOWN_PERMISSIONS:${unknown.join(',')}`);
    }
  }

  await client.query('DELETE FROM role_permissions WHERE role_code = $1', [params.roleCode]);

  if (params.permissionCodes.length > 0) {
    await client.query(
      `INSERT INTO role_permissions (role_code, permission_code, granted_by)
       SELECT $1, unnest($2::text[]), $3`,
      [params.roleCode, params.permissionCodes, params.grantedBy],
    );
  }

  const updated = await client.query<{ permission_code: string }>(
    `SELECT permission_code
     FROM role_permissions
     WHERE role_code = $1
     ORDER BY permission_code ASC`,
    [params.roleCode],
  );
  return updated.rows.map((row) => row.permission_code);
}
