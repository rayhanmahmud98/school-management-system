import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, LogOut, Trash2 } from 'lucide-react';
import type { ActiveSessionRecord } from '../../shared/schemas/auth.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { apiRequest } from '../lib/api.ts';

function formatTimestamp(iso: string): string {
  return new Date(iso).toLocaleString();
}

export function AccountSessionsView() {
  const { logoutAll, refreshSession } = useAuth();
  const [sessions, setSessions] = useState<ActiveSessionRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [signingOutAll, setSigningOutAll] = useState(false);

  const loadSessions = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiRequest<{ sessions: ActiveSessionRecord[] }>('/api/auth/sessions');
      setSessions(data.sessions);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load active sessions.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  async function handleRevoke(sessionId: string) {
    setRevokingId(sessionId);
    setError(null);
    try {
      const res = await apiRequest<{ success: true; signedOutCurrent: boolean }>(
        `/api/auth/sessions/${encodeURIComponent(sessionId)}`,
        { method: 'DELETE' },
      );
      if (res.signedOutCurrent) {
        await refreshSession();
        return;
      }
      await loadSessions();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to revoke session.');
    } finally {
      setRevokingId(null);
    }
  }

  async function handleLogoutAll() {
    setSigningOutAll(true);
    setError(null);
    try {
      await logoutAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sign out of all sessions.');
      setSigningOutAll(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Active sessions</h1>
          <p className="text-sm text-slate-600">
            Manage server-side sessions persisted in PostgreSQL for your account.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void handleLogoutAll()}
          disabled={signingOutAll || sessions.length === 0}
          className="inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0"
        >
          <LogOut className="h-4 w-4" aria-hidden="true" />
          {signingOutAll ? 'Signing out' : 'Sign out all devices'}
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2.5 border border-red-200 bg-red-50 px-4 py-3 rounded-md text-sm text-red-800"
        >
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
        <table className="w-full text-left border-collapse min-w-[680px]">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
              <th className="py-3 px-5">Session</th>
              <th className="py-3 px-5">IP address</th>
              <th className="py-3 px-5">Last active</th>
              <th className="py-3 px-5">Expires</th>
              <th className="py-3 px-5 text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 text-sm">
            {loading ? (
              <tr>
                <td colSpan={5} className="py-8 px-5 text-center text-slate-500">
                  Loading sessions...
                </td>
              </tr>
            ) : sessions.length === 0 ? (
              <tr>
                <td colSpan={5} className="py-8 px-5 text-center text-slate-500">
                  No active sessions found.
                </td>
              </tr>
            ) : (
              sessions.map((item) => (
                <tr key={item.id} className="hover:bg-slate-50/60 transition-colors">
                  <td className="py-3.5 px-5">
                    <div className="font-mono text-xs tabular-nums text-slate-900">
                      {item.id.slice(0, 8)}
                      {item.isCurrent ? ' · Current' : ''}
                    </div>
                    <div className="text-xs text-slate-500 truncate max-w-xs mt-0.5">
                      {item.userAgent ?? 'Unknown client'}
                    </div>
                  </td>
                  <td className="py-3.5 px-5 font-mono text-xs tabular-nums text-slate-600">
                    {item.ipAddress ?? '—'}
                  </td>
                  <td className="py-3.5 px-5 font-mono text-xs tabular-nums text-slate-600">
                    {formatTimestamp(item.lastSeenAt)}
                  </td>
                  <td className="py-3.5 px-5 font-mono text-xs tabular-nums text-slate-600">
                    {formatTimestamp(item.expiresAt)}
                  </td>
                  <td className="py-3.5 px-5 text-right">
                    <button
                      type="button"
                      onClick={() => void handleRevoke(item.id)}
                      disabled={revokingId === item.id}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      {revokingId === item.id ? 'Revoking' : 'Revoke'}
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
