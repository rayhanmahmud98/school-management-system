import type { AuthenticatedUser } from '../../shared/schemas/auth.ts';

export function can(user: AuthenticatedUser, permission: string): boolean {
  if (user.role === 'admin') {
    return true;
  }
  return user.permissions.includes(permission);
}

export function canAny(user: AuthenticatedUser, permissions: string[]): boolean {
  if (user.role === 'admin') {
    return true;
  }
  return permissions.some((permission) => user.permissions.includes(permission));
}

export function formatRoleLabel(role: string): string {
  if (role === 'parent') return 'Parent / Guardian';
  if (role === 'admin') return 'Administrator';
  return role.charAt(0).toUpperCase() + role.slice(1);
}
