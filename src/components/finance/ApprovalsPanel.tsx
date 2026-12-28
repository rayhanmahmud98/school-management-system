import { useCallback, useEffect, useState } from 'react';
import type { AuthenticatedUser } from '../../../shared/schemas/auth.ts';
import {
  APPROVAL_REQUEST_TYPES,
  APPROVAL_STATUSES,
  type ApprovalRequestType,
  type ApprovalStatus,
} from '../../../shared/schemas/finance.ts';
import { ApiClientError, apiRequest } from '../../lib/api.ts';
import { labelize, type ApprovalRequestItem } from './types.ts';

interface ApprovalsPanelProps {
  currentUser: AuthenticatedUser;
  canDecide: boolean;
  canRequest: boolean;
  money: (val: number | string) => string;
}

export function ApprovalsPanel({ currentUser, canDecide, canRequest, money }: ApprovalsPanelProps) {
  const [items, setItems] = useState<ApprovalRequestItem[]>([]);
  const [statusFilter, setStatusFilter] = useState<ApprovalStatus | ''>('pending');
  const [typeFilter, setTypeFilter] = useState<ApprovalRequestType | ''>('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const [deciding, setDeciding] = useState<{
    item: ApprovalRequestItem;
    action: 'approve' | 'reject';
  } | null>(null);
  const [decisionReason, setDecisionReason] = useState('');

  const loadApprovals = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (statusFilter) qs.set('status', statusFilter);
      if (typeFilter) qs.set('requestType', typeFilter);
      const res = await apiRequest<{ items: ApprovalRequestItem[] }>(
        `/api/finance/approvals?${qs.toString()}`,
      );
      setItems(res.items);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load approval queue.');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, typeFilter]);

  useEffect(() => {
    void loadApprovals();
  }, [loadApprovals]);

  async function handleDecide(e: React.FormEvent) {
    e.preventDefault();
    if (!deciding) return;
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ status: string }>(
        `/api/finance/approvals/${deciding.item.id}/decide`,
        {
          method: 'POST',
          body: JSON.stringify({
            action: deciding.action,
            reason: decisionReason.trim() || null,
          }),
        },
      );
      setNotice(
        `Request ${deciding.item.requestNumber} marked ${labelize(res.status)}.`,
      );
      setDeciding(null);
      setDecisionReason('');
      await loadApprovals();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to record approval decision.');
    }
  }

  async function handleCancelOwn(item: ApprovalRequestItem) {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/finance/approvals/${item.id}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'Cancelled by requester' }),
      });
      setNotice(`Request ${item.requestNumber} cancelled.`);
      await loadApprovals();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to cancel request.');
    }
  }

  return (
    <div className="space-y-5">
      <div className="p-3 text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-md">
        Strict maker/checker authorization is enforced on both server and database. Every sensitive request requires decision by a second distinct authorized user—self-approval is strictly blocked even for administrators.
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label="Filter approval status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as ApprovalStatus | '')}
          className="px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
        >
          <option value="">All statuses</option>
          {APPROVAL_STATUSES.map((s) => (
            <option key={s} value={s}>
              {labelize(s)}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter approval type"
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value as ApprovalRequestType | '')}
          className="px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
        >
          <option value="">All request types</option>
          {APPROVAL_REQUEST_TYPES.map((t) => (
            <option key={t} value={t}>
              {labelize(t)}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={() => void loadApprovals()}
          className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md"
        >
          Refresh
        </button>
      </div>

      {error && (
        <div className="p-3 text-sm text-rose-800 bg-rose-50 border border-rose-200 rounded-md">
          {error}
        </div>
      )}
      {notice && (
        <div className="p-3 text-sm text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-md">
          {notice}
        </div>
      )}

      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        {loading ? (
          <p className="p-6 text-sm text-slate-500">Loading approval requests...</p>
        ) : items.length === 0 ? (
          <p className="p-6 text-sm text-slate-500">No approval requests match the selected filter.</p>
        ) : (
          <div className="divide-y divide-slate-200">
            {items.map((item) => {
              const isOwn = item.requestedBy === currentUser.id;
              return (
                <article key={item.id} className="p-5 space-y-2 text-xs">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <p className="font-mono font-medium text-slate-900">
                        {item.requestNumber} · {labelize(item.requestType)}
                        {item.amount ? ` · ${money(item.amount)}` : ''}
                      </p>
                      <p className="text-slate-600 mt-0.5">{item.reason}</p>
                      <p className="text-slate-500 mt-1">
                        Requested by {item.requestedByName ?? 'Unknown'} on{' '}
                        {item.requestedAt.slice(0, 10)} · Required: {item.requiredPermission}
                      </p>
                    </div>
                    <span className="font-medium text-slate-700">{labelize(item.status)}</span>
                  </div>

                  {item.decidedByName && (
                    <p className="text-slate-600">
                      Decision by {item.decidedByName} on {item.decidedAt?.slice(0, 10)}
                      {item.decisionReason ? ` — "${item.decisionReason}"` : ''}
                    </p>
                  )}

                  {item.requestType === 'refund' && item.status === 'approved' && (
                    <p className="text-indigo-700 font-medium">
                      Refund accrued to Refunds Payable. Complete cash/bank/MFS payout execution in the Refunds tab.
                    </p>
                  )}

                  {item.status === 'pending' && (
                    <div className="flex flex-wrap items-center gap-3 pt-2">
                      {isOwn ? (
                        <span className="text-amber-700 font-medium">
                          You submitted this request. A second distinct authorized user must decide it.
                        </span>
                      ) : canDecide ? (
                        <>
                          <button
                            type="button"
                            onClick={() => setDeciding({ item, action: 'approve' })}
                            className="px-3 py-1.5 font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-md"
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeciding({ item, action: 'reject' })}
                            className="px-3 py-1.5 font-medium text-white bg-rose-700 hover:bg-rose-800 rounded-md"
                          >
                            Reject
                          </button>
                        </>
                      ) : null}
                      {isOwn && canRequest && (
                        <button
                          type="button"
                          onClick={() => void handleCancelOwn(item)}
                          className="text-slate-600 hover:text-slate-900 hover:underline"
                        >
                          Cancel request
                        </button>
                      )}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>

      {deciding && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <form
            onSubmit={(e) => void handleDecide(e)}
            className="bg-white border border-slate-200 rounded-lg p-6 w-full max-w-md space-y-4"
          >
            <h3 className="text-base font-semibold text-slate-900">
              {deciding.action === 'approve' ? 'Approve' : 'Reject'} {deciding.item.requestNumber}
            </h3>
            <p className="text-xs text-slate-600">
              {labelize(deciding.item.requestType)} — {deciding.item.reason}
            </p>
            <textarea
              required={deciding.action === 'reject'}
              minLength={deciding.action === 'reject' ? 3 : undefined}
              rows={3}
              aria-label="Decision notes"
              value={decisionReason}
              onChange={(e) => setDecisionReason(e.target.value)}
              placeholder={
                deciding.action === 'reject'
                  ? 'Mandatory rejection reason...'
                  : 'Optional approval notes...'
              }
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setDeciding(null);
                  setDecisionReason('');
                }}
                className="px-3 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-md"
              >
                Cancel
              </button>
              <button
                type="submit"
                className={`px-4 py-2 text-xs font-medium text-white rounded-md ${
                  deciding.action === 'approve'
                    ? 'bg-emerald-700 hover:bg-emerald-800'
                    : 'bg-rose-700 hover:bg-rose-800'
                }`}
              >
                Confirm {deciding.action}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
