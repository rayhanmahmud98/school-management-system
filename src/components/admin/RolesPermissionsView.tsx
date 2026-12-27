import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertCircle, CheckCircle2, RotateCcw, Save } from 'lucide-react';
import type {
  PermissionDefinition,
  RoleWithPermissions,
} from '../../../shared/schemas/admin.ts';
import type { AuthenticatedUser, UserRole } from '../../../shared/schemas/auth.ts';
import { apiRequest } from '../../lib/api.ts';
import { can } from '../../lib/permissions.ts';

interface RolesPermissionsViewProps {
  currentUser: AuthenticatedUser;
}

const LOCKED_ADMIN_PERMISSIONS = new Set([
  'users.read',
  'users.create',
  'users.update',
  'users.deactivate',
  'users.reset_password',
  'roles.read',
  'roles.manage',
  'audit.read',
  'sessions.revoke_any',
]);

export function RolesPermissionsView({ currentUser }: RolesPermissionsViewProps) {
  const canManage = currentUser.role === 'admin' && can(currentUser, 'roles.manage');

  const [roles, setRoles] = useState<RoleWithPermissions[]>([]);
  const [permissions, setPermissions] = useState<PermissionDefinition[]>([]);
  const [selectedRoleCode, setSelectedRoleCode] = useState<UserRole>('principal');
  const [draftCodes, setDraftCodes] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [rolesRes, permsRes] = await Promise.all([
        apiRequest<{ roles: RoleWithPermissions[] }>('/api/admin/roles'),
        apiRequest<{ permissions: PermissionDefinition[] }>('/api/admin/permissions'),
      ]);
      setRoles(rolesRes.roles);
      setPermissions(permsRes.permissions);
      const selected = rolesRes.roles.find((r) => r.code === selectedRoleCode) ?? rolesRes.roles[0];
      if (selected) {
        setSelectedRoleCode(selected.code);
        setDraftCodes(selected.permissionCodes);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load roles and permissions.');
    } finally {
      setLoading(false);
    }
  }, [selectedRoleCode]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const selectedRole = useMemo(
    () => roles.find((r) => r.code === selectedRoleCode) ?? null,
    [roles, selectedRoleCode],
  );

  const groupedPermissions = useMemo(() => {
    const groups = new Map<string, PermissionDefinition[]>();
    for (const permission of permissions) {
      const list = groups.get(permission.module);
      if (list) {
        list.push(permission);
      } else {
        groups.set(permission.module, [permission]);
      }
    }
    return Array.from(groups.entries());
  }, [permissions]);

  const isDirty = useMemo(() => {
    if (!selectedRole) return false;
    const saved = [...selectedRole.permissionCodes].sort().join(',');
    const draft = [...draftCodes].sort().join(',');
    return saved !== draft;
  }, [selectedRole, draftCodes]);

  function handleSelectRole(role: RoleWithPermissions) {
    setNotice(null);
    setError(null);
    setSelectedRoleCode(role.code);
    setDraftCodes(role.permissionCodes);
  }

  function handleTogglePermission(code: string) {
    if (!canManage) return;
    if (selectedRoleCode === 'admin' && LOCKED_ADMIN_PERMISSIONS.has(code)) return;
    setDraftCodes((prev) =>
      prev.includes(code) ? prev.filter((item) => item !== code) : [...prev, code],
    );
  }

  async function handleSave() {
    if (!selectedRole) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ roleCode: UserRole; permissionCodes: string[] }>(
        `/api/admin/roles/${selectedRole.code}/permissions`,
        {
          method: 'PUT',
          body: JSON.stringify({ permissionCodes: draftCodes }),
        },
      );
      setRoles((prev) =>
        prev.map((role) =>
          role.code === res.roleCode
            ? { ...role, permissionCodes: res.permissionCodes }
            : role,
        ),
      );
      setDraftCodes(res.permissionCodes);
      setNotice(`Saved permissions for ${selectedRole.displayName}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save permissions.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
            Roles & permissions
          </h1>
          <p className="text-sm text-slate-600">
            Inspect institutional roles and manage database-backed RBAC grants.
          </p>
        </div>

        {canManage && selectedRole && (
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={!isDirty || saving}
              onClick={() => setDraftCodes(selectedRole.permissionCodes)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-40 rounded-md"
            >
              <RotateCcw className="h-4 w-4" aria-hidden="true" />
              Reset
            </button>
            <button
              type="button"
              disabled={!isDirty || saving}
              onClick={() => void handleSave()}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-40 rounded-md"
            >
              <Save className="h-4 w-4" aria-hidden="true" />
              {saving ? 'Saving' : 'Save changes'}
            </button>
          </div>
        )}
      </div>

      {notice && (
        <div className="flex items-center gap-2 border border-emerald-200 bg-emerald-50 px-4 py-2.5 rounded-md text-sm text-emerald-800">
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{notice}</span>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2.5 border border-red-200 bg-red-50 px-4 py-3 rounded-md text-sm text-red-800"
        >
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {loading ? (
        <div className="bg-white border border-slate-200 rounded-lg p-8 text-sm text-slate-500 text-center">
          Loading roles and permission matrix...
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-4 bg-white border border-slate-200 rounded-lg divide-y divide-slate-200 overflow-hidden">
            {roles.map((role) => {
              const active = role.code === selectedRoleCode;
              return (
                <button
                  key={role.code}
                  type="button"
                  onClick={() => handleSelectRole(role)}
                  className={`w-full text-left px-4 py-3.5 transition-colors ${
                    active ? 'bg-slate-100' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-sm font-medium text-slate-900">{role.displayName}</span>
                    <span className="font-mono text-xs tabular-nums text-slate-500">
                      {role.userCount} {role.userCount === 1 ? 'user' : 'users'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 mt-1 line-clamp-2">{role.description}</p>
                </button>
              );
            })}
          </div>

          <div className="lg:col-span-8 bg-white border border-slate-200 rounded-lg overflow-hidden">
            {selectedRole && (
              <>
                <div className="px-6 py-4 border-b border-slate-200 flex items-baseline justify-between gap-4">
                  <div>
                    <h2 className="text-base font-semibold text-slate-900">
                      {selectedRole.displayName}
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">{selectedRole.description}</p>
                  </div>
                  <span className="font-mono text-xs tabular-nums text-slate-500 shrink-0">
                    {draftCodes.length} / {permissions.length} granted
                  </span>
                </div>

                {selectedRole.code === 'admin' && (
                  <div className="px-6 py-2.5 bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                    Core administrative permissions are locked for the Administrator role to prevent
                    account lockout.
                  </div>
                )}

                <div className="divide-y divide-slate-200">
                  {groupedPermissions.map(([moduleName, items]) => (
                    <div key={moduleName} className="px-6 py-4 space-y-3">
                      <h3 className="text-xs font-semibold text-slate-500">{moduleName}</h3>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        {items.map((permission) => {
                          const checked = draftCodes.includes(permission.code);
                          const locked =
                            selectedRole.code === 'admin' &&
                            LOCKED_ADMIN_PERMISSIONS.has(permission.code);
                          return (
                            <label
                              key={permission.code}
                              className={`flex items-start gap-2.5 text-sm ${
                                canManage && !locked ? 'cursor-pointer' : 'cursor-default opacity-80'
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={!canManage || locked}
                                onChange={() => handleTogglePermission(permission.code)}
                                className="h-4 w-4 mt-0.5 rounded border-slate-300 text-blue-700"
                              />
                              <span className="min-w-0">
                                <span className="block font-medium text-slate-900">
                                  {permission.displayName}
                                </span>
                                <span className="block text-xs text-slate-500">
                                  {permission.description}
                                </span>
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
