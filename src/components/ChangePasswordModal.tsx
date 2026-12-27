import { useState, type FormEvent } from 'react';
import { AlertCircle, CheckCircle2, KeyRound, X } from 'lucide-react';
import { changePasswordSchema } from '../../shared/schemas/auth.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { ApiClientError, apiRequest } from '../lib/api.ts';

interface ChangePasswordModalProps {
  forced?: boolean;
  onClose: () => void;
}

export function ChangePasswordModal({ forced = false, onClose }: ChangePasswordModalProps) {
  const { refreshSession } = useAuth();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [success, setSuccess] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setFieldErrors({});

    const parsed = changePasswordSchema.safeParse({
      currentPassword,
      newPassword,
      confirmPassword,
    });
    if (!parsed.success) {
      const nextErrors: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0];
        if (typeof key === 'string' && !nextErrors[key]) {
          nextErrors[key] = issue.message;
        }
      }
      setFieldErrors(nextErrors);
      return;
    }

    setSubmitting(true);
    try {
      await apiRequest<{ success: true }>('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify(parsed.data),
      });
      setSuccess(true);
      await refreshSession();
      onClose();
    } catch (err) {
      if (err instanceof ApiClientError && err.details) {
        const nextErrors: Record<string, string> = {};
        for (const detail of err.details) {
          nextErrors[detail.field] = detail.message;
        }
        setFieldErrors(nextErrors);
      }
      setError(err instanceof Error ? err.message : 'Unable to update password.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="change-password-title"
    >
      <div className="w-full max-w-md bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-blue-700" aria-hidden="true" />
            <h2 id="change-password-title" className="text-base font-semibold text-slate-900">
              {forced ? 'Password change required' : 'Change password'}
            </h2>
          </div>
          {!forced && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close dialog"
              className="p-1 text-slate-500 hover:text-slate-900 rounded-md"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} noValidate className="p-6 space-y-4">
          <p className="text-sm text-slate-600">
            {forced
              ? 'An administrator reset your password. Choose a new password to continue.'
              : 'Updating your password will sign out your other active sessions.'}
          </p>

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 border border-red-200 bg-red-50 px-3 py-2.5 rounded-md text-sm text-red-800"
            >
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          {success && (
            <div className="flex items-start gap-2 border border-emerald-200 bg-emerald-50 px-3 py-2.5 rounded-md text-sm text-emerald-800">
              <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>Password updated.</span>
            </div>
          )}

          <div className="space-y-1.5">
            <label htmlFor="currentPassword" className="block text-sm font-medium text-slate-800">
              Current password
            </label>
            <input
              id="currentPassword"
              type="password"
              autoComplete="current-password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className="w-full h-10 px-3 text-sm bg-white border border-slate-300 rounded-md"
            />
            {fieldErrors.currentPassword && (
              <p className="text-xs text-red-700">{fieldErrors.currentPassword}</p>
            )}
          </div>

          <div className="space-y-1.5">
            <label htmlFor="newPassword" className="block text-sm font-medium text-slate-800">
              New password
            </label>
            <input
              id="newPassword"
              type="password"
              autoComplete="new-password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="w-full h-10 px-3 text-sm bg-white border border-slate-300 rounded-md"
              placeholder="Minimum 10 characters"
            />
            {fieldErrors.newPassword && (
              <p className="text-xs text-red-700">{fieldErrors.newPassword}</p>
            )}
          </div>

          <div className="space-y-1.5">
            <label htmlFor="confirmNewPassword" className="block text-sm font-medium text-slate-800">
              Confirm new password
            </label>
            <input
              id="confirmNewPassword"
              type="password"
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              className="w-full h-10 px-3 text-sm bg-white border border-slate-300 rounded-md"
            />
            {fieldErrors.confirmPassword && (
              <p className="text-xs text-red-700">{fieldErrors.confirmPassword}</p>
            )}
          </div>

          <div className="pt-2 flex items-center justify-end gap-2">
            {!forced && (
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
              >
                Cancel
              </button>
            )}
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-md"
            >
              {submitting ? 'Updating' : 'Update password'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
