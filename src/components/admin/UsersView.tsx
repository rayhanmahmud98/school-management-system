import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  KeyRound,
  MonitorSmartphone,
  Pencil,
  Plus,
  Search,
  Trash2,
  UserCheck,
  UserX,
  X,
} from 'lucide-react';
import {
  createUserSchema,
  resetUserPasswordSchema,
  updateUserSchema,
  type AdminUserRecord,
  type PaginatedResponse,
} from '../../../shared/schemas/admin.ts';
import {
  USER_ROLES,
  type ActiveSessionRecord,
  type AuthenticatedUser,
  type UserRole,
} from '../../../shared/schemas/auth.ts';
import { ApiClientError, apiRequest } from '../../lib/api.ts';
import { can, formatRoleLabel } from '../../lib/permissions.ts';

interface UsersViewProps {
  currentUser: AuthenticatedUser;
}

type ActiveModal =
  | { type: 'create' }
  | { type: 'edit'; user: AdminUserRecord }
  | { type: 'reset-password'; user: AdminUserRecord }
  | { type: 'status'; user: AdminUserRecord }
  | { type: 'sessions'; user: AdminUserRecord }
  | null;

function formatDateTime(iso: string | null): string {
  if (!iso) return 'Never';
  return new Date(iso).toLocaleString();
}

export function UsersView({ currentUser }: UsersViewProps) {
  const canCreate = can(currentUser, 'users.create');
  const canUpdate = can(currentUser, 'users.update');
  const canDeactivate = can(currentUser, 'users.deactivate');
  const canResetPassword = can(currentUser, 'users.reset_password');
  const canManageSessions = can(currentUser, 'sessions.revoke_any');
  const isAdmin = currentUser.role === 'admin';

  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [page, setPage] = useState(1);

  const [data, setData] = useState<PaginatedResponse<AdminUserRecord> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [modal, setModal] = useState<ActiveModal>(null);

  const loadUsers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        page: String(page),
        pageSize: '20',
        role: roleFilter,
        status: statusFilter,
      });
      if (search.trim()) {
        params.set('search', search.trim());
      }
      const result = await apiRequest<PaginatedResponse<AdminUserRecord>>(
        `/api/admin/users?${params.toString()}`,
      );
      setData(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load users.');
    } finally {
      setLoading(false);
    }
  }, [page, roleFilter, statusFilter, search]);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  function handleSearchSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPage(1);
    setSearch(searchInput);
  }

  function handleModalSuccess(message: string) {
    setModal(null);
    setNotice(message);
    void loadUsers();
  }

  const assignableRoles = isAdmin ? USER_ROLES : USER_ROLES.filter((role) => role !== 'admin');

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Users</h1>
          <p className="text-sm text-slate-600">
            Manage institutional user accounts, roles, access status, and active sessions.
          </p>
        </div>

        {canCreate && (
          <button
            type="button"
            onClick={() => {
              setNotice(null);
              setModal({ type: 'create' });
            }}
            className="inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            Add user
          </button>
        )}
      </div>

      {notice && (
        <div className="flex items-center justify-between gap-3 border border-emerald-200 bg-emerald-50 px-4 py-2.5 rounded-md text-sm text-emerald-800">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{notice}</span>
          </div>
          <button
            type="button"
            onClick={() => setNotice(null)}
            aria-label="Dismiss notification"
            className="text-emerald-700 hover:text-emerald-900"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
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

      <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-col lg:flex-row lg:items-center gap-3">
        <form onSubmit={handleSearchSubmit} className="flex-1 flex items-center gap-2">
          <div className="relative flex-1">
            <Search
              className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search by name or email..."
              className="w-full h-9 pl-9 pr-3 text-sm bg-white border border-slate-300 rounded-md"
            />
          </div>
          <button
            type="submit"
            className="h-9 px-3.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap shrink-0"
          >
            Search
          </button>
        </form>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Filter by role"
            value={roleFilter}
            onChange={(e) => {
              setPage(1);
              setRoleFilter(e.target.value);
            }}
            className="h-9 px-3 text-sm bg-white border border-slate-300 rounded-md text-slate-800"
          >
            <option value="all">All roles</option>
            {USER_ROLES.map((role) => (
              <option key={role} value={role}>
                {formatRoleLabel(role)}
              </option>
            ))}
          </select>

          <div
            className="inline-flex items-center p-1 bg-slate-100 rounded-md"
            role="group"
            aria-label="Filter by account status"
          >
            {(['all', 'active', 'inactive'] as const).map((status) => (
              <button
                key={status}
                type="button"
                onClick={() => {
                  setPage(1);
                  setStatusFilter(status);
                }}
                className={`px-3 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  statusFilter === status
                    ? 'bg-white text-slate-900 border border-slate-200'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {status === 'all' ? 'All' : status === 'active' ? 'Active' : 'Inactive'}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
        <table className="w-full text-left border-collapse min-w-[820px]">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
              <th className="py-3 px-5">User</th>
              <th className="py-3 px-4">Role</th>
              <th className="py-3 px-4">Status</th>
              <th className="py-3 px-4 text-right">Sessions</th>
              <th className="py-3 px-4">Last sign-in</th>
              <th className="py-3 px-5 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 text-sm">
            {loading ? (
              <tr>
                <td colSpan={6} className="py-10 px-5 text-center text-slate-500">
                  Loading users...
                </td>
              </tr>
            ) : !data || data.items.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-10 px-5 text-center text-slate-500">
                  No users match the current filters.
                </td>
              </tr>
            ) : (
              data.items.map((user) => {
                const targetLocked = user.role === 'admin' && !isAdmin;
                const isSelf = user.id === currentUser.id;
                return (
                  <tr key={user.id} className="hover:bg-slate-50/60 transition-colors">
                    <td className="py-3.5 px-5">
                      <div className="font-medium text-slate-900">
                        {user.fullName}
                        {isSelf && (
                          <span className="ml-2 text-xs font-normal text-slate-500">You</span>
                        )}
                      </div>
                      <div className="text-xs text-slate-500">
                        {user.email}
                        {user.phone ? ` · ${user.phone}` : ''}
                      </div>
                    </td>
                    <td className="py-3.5 px-4 text-slate-700">{formatRoleLabel(user.role)}</td>
                    <td className="py-3.5 px-4">
                      <span
                        className={`text-xs font-medium ${
                          user.isActive ? 'text-emerald-700' : 'text-slate-500'
                        }`}
                      >
                        {user.isActive ? 'Active' : 'Inactive'}
                      </span>
                      {user.mustChangePassword && (
                        <span className="block text-[11px] text-amber-700 mt-0.5">
                          Password reset pending
                        </span>
                      )}
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono text-xs tabular-nums text-slate-700">
                      {user.activeSessionCount}
                    </td>
                    <td className="py-3.5 px-4 font-mono text-xs tabular-nums text-slate-600">
                      {formatDateTime(user.lastLoginAt)}
                    </td>
                    <td className="py-3.5 px-5">
                      <div className="flex items-center justify-end gap-1">
                        {canUpdate && !targetLocked && (
                          <button
                            type="button"
                            onClick={() => setModal({ type: 'edit', user })}
                            title="Edit user"
                            aria-label={`Edit ${user.fullName}`}
                            className="p-1.5 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-md"
                          >
                            <Pencil className="h-4 w-4" aria-hidden="true" />
                          </button>
                        )}
                        {canResetPassword && !targetLocked && (
                          <button
                            type="button"
                            onClick={() => setModal({ type: 'reset-password', user })}
                            title="Reset password"
                            aria-label={`Reset password for ${user.fullName}`}
                            className="p-1.5 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-md"
                          >
                            <KeyRound className="h-4 w-4" aria-hidden="true" />
                          </button>
                        )}
                        {canManageSessions && !targetLocked && (
                          <button
                            type="button"
                            onClick={() => setModal({ type: 'sessions', user })}
                            title="Manage active sessions"
                            aria-label={`Manage sessions for ${user.fullName}`}
                            className="p-1.5 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-md"
                          >
                            <MonitorSmartphone className="h-4 w-4" aria-hidden="true" />
                          </button>
                        )}
                        {canDeactivate && !targetLocked && !isSelf && (
                          <button
                            type="button"
                            onClick={() => setModal({ type: 'status', user })}
                            title={user.isActive ? 'Deactivate user' : 'Activate user'}
                            aria-label={`${user.isActive ? 'Deactivate' : 'Activate'} ${user.fullName}`}
                            className={`p-1.5 rounded-md ${
                              user.isActive
                                ? 'text-red-600 hover:bg-red-50'
                                : 'text-emerald-700 hover:bg-emerald-50'
                            }`}
                          >
                            {user.isActive ? (
                              <UserX className="h-4 w-4" aria-hidden="true" />
                            ) : (
                              <UserCheck className="h-4 w-4" aria-hidden="true" />
                            )}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>

        {data && data.pagination.totalItems > 0 && (
          <div className="px-5 py-3 border-t border-slate-200 flex items-center justify-between gap-4 text-xs text-slate-600">
            <span className="tabular-nums">
              Showing page {data.pagination.page} of {data.pagination.totalPages} ·{' '}
              {data.pagination.totalItems} total
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-40 rounded-md"
              >
                <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                Previous
              </button>
              <button
                type="button"
                disabled={page >= data.pagination.totalPages}
                onClick={() => setPage((p) => p + 1)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-40 rounded-md"
              >
                Next
                <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}
      </div>

      {modal?.type === 'create' && (
        <CreateUserModal
          roles={assignableRoles}
          onClose={() => setModal(null)}
          onSuccess={(email) => handleModalSuccess(`Created account for ${email}.`)}
        />
      )}

      {modal?.type === 'edit' && (
        <EditUserModal
          user={modal.user}
          roles={assignableRoles}
          onClose={() => setModal(null)}
          onSuccess={(name) => handleModalSuccess(`Updated ${name}.`)}
        />
      )}

      {modal?.type === 'reset-password' && (
        <ResetPasswordModal
          user={modal.user}
          onClose={() => setModal(null)}
          onSuccess={(name) => handleModalSuccess(`Password reset for ${name}.`)}
        />
      )}

      {modal?.type === 'status' && (
        <ToggleStatusModal
          user={modal.user}
          onClose={() => setModal(null)}
          onSuccess={(name, nextActive) =>
            handleModalSuccess(`${name} has been ${nextActive ? 'activated' : 'deactivated'}.`)
          }
        />
      )}

      {modal?.type === 'sessions' && (
        <UserSessionsModal
          user={modal.user}
          onClose={() => setModal(null)}
          onChanged={() => void loadUsers()}
        />
      )}
    </div>
  );
}

function ModalFrame({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-lg bg-white border border-slate-200 rounded-lg overflow-hidden max-h-[90vh] flex flex-col">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4 shrink-0">
          <h2 className="text-base font-semibold text-slate-900">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="p-1 text-slate-500 hover:text-slate-900 rounded-md"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        <div className="p-6 overflow-y-auto">{children}</div>
      </div>
    </div>
  );
}

function CreateUserModal({
  roles,
  onClose,
  onSuccess,
}: {
  roles: readonly UserRole[];
  onClose: () => void;
  onSuccess: (email: string) => void;
}) {
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [role, setRole] = useState<UserRole>(roles.includes('teacher') ? 'teacher' : roles[0] ?? 'staff');
  const [password, setPassword] = useState('');
  const [mustChangePassword, setMustChangePassword] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setFieldErrors({});

    const parsed = createUserSchema.safeParse({
      fullName,
      email,
      phone: phone || null,
      role,
      password,
      mustChangePassword,
    });
    if (!parsed.success) {
      const next: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0];
        if (typeof key === 'string' && !next[key]) next[key] = issue.message;
      }
      setFieldErrors(next);
      return;
    }

    setSubmitting(true);
    try {
      const result = await apiRequest<{ user: AdminUserRecord }>('/api/admin/users', {
        method: 'POST',
        body: JSON.stringify(parsed.data),
      });
      onSuccess(result.user.email);
    } catch (err) {
      if (err instanceof ApiClientError && err.details) {
        const next: Record<string, string> = {};
        for (const d of err.details) next[d.field] = d.message;
        setFieldErrors(next);
      }
      setError(err instanceof Error ? err.message : 'Unable to create user.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <ModalFrame title="Add user account" onClose={onClose}>
      <form onSubmit={(e) => void handleSubmit(e)} noValidate className="space-y-4">
        {error && (
          <div role="alert" className="border border-red-200 bg-red-50 px-3 py-2 rounded-md text-sm text-red-800">
            {error}
          </div>
        )}
        <div className="space-y-1">
          <label className="block text-sm font-medium text-slate-800">Full name</label>
          <input
            type="text"
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
          />
          {fieldErrors.fullName && <p className="text-xs text-red-700">{fieldErrors.fullName}</p>}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-1">
            <label className="block text-sm font-medium text-slate-800">Email address</label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
            />
            {fieldErrors.email && <p className="text-xs text-red-700">{fieldErrors.email}</p>}
          </div>
          <div className="space-y-1">
            <label className="block text-sm font-medium text-slate-800">Phone (optional)</label>
            <input
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
            />
            {fieldErrors.phone && <p className="text-xs text-red-700">{fieldErrors.phone}</p>}
          </div>
        </div>
        <div className="space-y-1">
          <label className="block text-sm font-medium text-slate-800">Role</label>
          <select
            value={role}
            onChange={(e) => setRole(e.target.value as UserRole)}
            className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md bg-white"
          >
            {roles.map((r) => (
              <option key={r} value={r}>
                {formatRoleLabel(r)}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <label className="block text-sm font-medium text-slate-800">Temporary password</label>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Minimum 10 characters"
            className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
          />
          {fieldErrors.password && <p className="text-xs text-red-700">{fieldErrors.password}</p>}
        </div>
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input
            type="checkbox"
            checked={mustChangePassword}
            onChange={(e) => setMustChangePassword(e.target.checked)}
            className="h-4 w-4 rounded border-slate-300"
          />
          Require password change on next sign-in
        </label>
        <div className="pt-2 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-md"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-md"
          >
            {submitting ? 'Creating' : 'Create user'}
          </button>
        </div>
      </form>
    </ModalFrame>
  );
}

function EditUserModal({
  user,
  roles,
  onClose,
  onSuccess,
}: {
  user: AdminUserRecord;
  roles: readonly UserRole[];
  onClose: () => void;
  onSuccess: (name: string) => void;
}) {
  const [fullName, setFullName] = useState(user.fullName);
  const [email, setEmail] = useState(user.email);
  const [phone, setPhone] = useState(user.phone ?? '');
  const [role, setRole] = useState<UserRole>(user.role);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    const parsed = updateUserSchema.safeParse({
      fullName,
      email,
      phone: phone || null,
      role,
    });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Check form values.');
      return;
    }

    setSubmitting(true);
    try {
      const result = await apiRequest<{ user: AdminUserRecord }>(`/api/admin/users/${user.id}`, {
        method: 'PATCH',
        body: JSON.stringify(parsed.data),
      });
      onSuccess(result.user.fullName);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update user.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <ModalFrame title={`Edit ${user.fullName}`} onClose={onClose}>
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
        {error && (
          <div role="alert" className="border border-red-200 bg-red-50 px-3 py-2 rounded-md text-sm text-red-800">
            {error}
          </div>
        )}
        <div className="space-y-1">
          <label className="block text-sm font-medium text-slate-800">Full name</label>
          <input
            type="text"
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
          />
        </div>
        <div className="space-y-1">
          <label className="block text-sm font-medium text-slate-800">Email address</label>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
          />
        </div>
        <div className="space-y-1">
          <label className="block text-sm font-medium text-slate-800">Phone</label>
          <input
            type="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
          />
        </div>
        <div className="space-y-1">
          <label className="block text-sm font-medium text-slate-800">Role</label>
          <select
            value={role}
            onChange={(e) => setRole(e.target.value as UserRole)}
            className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md bg-white"
          >
            {roles.map((r) => (
              <option key={r} value={r}>
                {formatRoleLabel(r)}
              </option>
            ))}
          </select>
        </div>
        <div className="pt-2 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-md"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-md"
          >
            {submitting ? 'Saving' : 'Save changes'}
          </button>
        </div>
      </form>
    </ModalFrame>
  );
}

function ResetPasswordModal({
  user,
  onClose,
  onSuccess,
}: {
  user: AdminUserRecord;
  onClose: () => void;
  onSuccess: (name: string) => void;
}) {
  const [newPassword, setNewPassword] = useState('');
  const [mustChangePassword, setMustChangePassword] = useState(true);
  const [revokeSessions, setRevokeSessions] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const parsed = resetUserPasswordSchema.safeParse({
      newPassword,
      mustChangePassword,
      revokeSessions,
    });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Invalid password.');
      return;
    }

    setSubmitting(true);
    try {
      await apiRequest(`/api/admin/users/${user.id}/reset-password`, {
        method: 'POST',
        body: JSON.stringify(parsed.data),
      });
      onSuccess(user.fullName);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reset password.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <ModalFrame title={`Reset password · ${user.fullName}`} onClose={onClose}>
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
        {error && (
          <div role="alert" className="border border-red-200 bg-red-50 px-3 py-2 rounded-md text-sm text-red-800">
            {error}
          </div>
        )}
        <div className="space-y-1">
          <label className="block text-sm font-medium text-slate-800">New temporary password</label>
          <input
            type="password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            placeholder="Minimum 10 characters"
            className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
          />
        </div>
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input
            type="checkbox"
            checked={mustChangePassword}
            onChange={(e) => setMustChangePassword(e.target.checked)}
            className="h-4 w-4 rounded border-slate-300"
          />
          Require password change on next sign-in
        </label>
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input
            type="checkbox"
            checked={revokeSessions}
            onChange={(e) => setRevokeSessions(e.target.checked)}
            className="h-4 w-4 rounded border-slate-300"
          />
          Revoke all existing sessions for this user
        </label>
        <div className="pt-2 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-md"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-md"
          >
            {submitting ? 'Resetting' : 'Reset password'}
          </button>
        </div>
      </form>
    </ModalFrame>
  );
}

function ToggleStatusModal({
  user,
  onClose,
  onSuccess,
}: {
  user: AdminUserRecord;
  onClose: () => void;
  onSuccess: (name: string, nextActive: boolean) => void;
}) {
  const nextActive = !user.isActive;
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleConfirm() {
    setSubmitting(true);
    setError(null);
    try {
      await apiRequest(`/api/admin/users/${user.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: nextActive, reason: reason.trim() || undefined }),
      });
      onSuccess(user.fullName, nextActive);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update account status.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <ModalFrame
      title={nextActive ? `Activate ${user.fullName}` : `Deactivate ${user.fullName}`}
      onClose={onClose}
    >
      <div className="space-y-4">
        <p className="text-sm text-slate-600">
          {nextActive
            ? 'This restores sign-in access while preserving the existing account history.'
            : 'This immediately blocks sign-in and revokes all active sessions. Historical academic, financial, and audit records are preserved.'}
        </p>
        {error && (
          <div role="alert" className="border border-red-200 bg-red-50 px-3 py-2 rounded-md text-sm text-red-800">
            {error}
          </div>
        )}
        <div className="space-y-1">
          <label className="block text-sm font-medium text-slate-800">Reason (optional)</label>
          <input
            type="text"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Recorded in the audit log"
            className="w-full h-10 px-3 text-sm border border-slate-300 rounded-md"
          />
        </div>
        <div className="pt-2 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-md"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleConfirm()}
            disabled={submitting}
            className={`px-4 py-2 text-sm font-medium text-white disabled:opacity-60 rounded-md ${
              nextActive ? 'bg-blue-700 hover:bg-blue-800' : 'bg-red-700 hover:bg-red-800'
            }`}
          >
            {submitting
              ? 'Updating'
              : nextActive
                ? 'Activate account'
                : 'Deactivate account'}
          </button>
        </div>
      </div>
    </ModalFrame>
  );
}

function UserSessionsModal({
  user,
  onClose,
  onChanged,
}: {
  user: AdminUserRecord;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [sessions, setSessions] = useState<ActiveSessionRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await apiRequest<{ sessions: ActiveSessionRecord[] }>(
        `/api/admin/users/${user.id}/sessions`,
      );
      setSessions(result.sessions);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load sessions.');
    } finally {
      setLoading(false);
    }
  }, [user.id]);

  useEffect(() => {
    void load();
  }, [load]);

  async function revokeOne(sessionId: string) {
    setError(null);
    try {
      await apiRequest(`/api/admin/users/${user.id}/sessions/${sessionId}`, { method: 'DELETE' });
      onChanged();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to revoke session.');
    }
  }

  async function revokeAll() {
    setError(null);
    try {
      await apiRequest(`/api/admin/users/${user.id}/sessions`, { method: 'DELETE' });
      onChanged();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to revoke sessions.');
    }
  }

  return (
    <ModalFrame title={`Sessions · ${user.fullName}`} onClose={onClose}>
      <div className="space-y-4">
        {error && (
          <div role="alert" className="border border-red-200 bg-red-50 px-3 py-2 rounded-md text-sm text-red-800">
            {error}
          </div>
        )}
        {loading ? (
          <p className="text-sm text-slate-500">Loading active sessions...</p>
        ) : sessions.length === 0 ? (
          <p className="text-sm text-slate-500">No active sessions for this user.</p>
        ) : (
          <div className="divide-y divide-slate-200 border border-slate-200 rounded-md">
            {sessions.map((item) => (
              <div key={item.id} className="p-3.5 flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="font-mono text-xs text-slate-900">
                    {item.id.slice(0, 8)} · {item.ipAddress ?? 'Unknown IP'}
                  </div>
                  <div className="text-xs text-slate-500 truncate">
                    {item.userAgent ?? 'Unknown client'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void revokeOne(item.id)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50 rounded-md shrink-0"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Revoke
                </button>
              </div>
            ))}
          </div>
        )}
        <div className="pt-2 flex items-center justify-between gap-2">
          <button
            type="button"
            disabled={sessions.length === 0}
            onClick={() => void revokeAll()}
            className="px-3.5 py-2 text-xs font-medium text-red-700 border border-red-200 bg-white hover:bg-red-50 disabled:opacity-40 rounded-md"
          >
            Revoke all sessions
          </button>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-md"
          >
            Close
          </button>
        </div>
      </div>
    </ModalFrame>
  );
}
