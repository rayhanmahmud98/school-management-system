import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, RefreshCw, RotateCcw, XCircle } from 'lucide-react';
import type { AuthenticatedUser } from '../../../shared/schemas/auth.ts';
import { ApiClientError, apiRequest } from '../../lib/api.ts';
import {
  labelize,
  type ApprovalRequestItem,
  type PaymentListItemDto,
} from './types.ts';

interface PaymentReversalsPanelProps {
  currentUser: AuthenticatedUser;
  money: (value: string | number) => string;
}

const APPROVAL_BADGE: Record<string, string> = {
  pending: 'bg-amber-50 text-amber-800 border-amber-200',
  approved: 'bg-indigo-50 text-indigo-700 border-indigo-200',
  executed: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  rejected: 'bg-rose-50 text-rose-800 border-rose-200',
  cancelled: 'bg-slate-100 text-slate-600 border-slate-300',
};

export function PaymentReversalsPanel({ currentUser, money }: PaymentReversalsPanelProps) {
  const isFamily = currentUser.role === 'student' || currentUser.role === 'parent';
  const canRequest =
    !isFamily &&
    (currentUser.role === 'admin' ||
      currentUser.permissions.includes('finance.payment.reverse.request') ||
      currentUser.permissions.includes('finance.payments.refund') ||
      currentUser.permissions.includes('finance.approvals.request'));
  const canDecide =
    !isFamily &&
    (currentUser.role === 'admin' ||
      currentUser.permissions.includes('finance.payment.reverse.approve') ||
      currentUser.permissions.includes('finance.approvals.decide'));

  const [requests, setRequests] = useState<ApprovalRequestItem[]>([]);
  const [eligiblePayments, setEligiblePayments] = useState<PaymentListItemDto[]>([]);
  const [statusFilter, setStatusFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Request form
  const [selectedPaymentId, setSelectedPaymentId] = useState('');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Decision modal
  const [deciding, setDeciding] = useState<{
    item: ApprovalRequestItem;
    action: 'approve' | 'reject';
  } | null>(null);
  const [decisionReason, setDecisionReason] = useState('');
  const [decisionBusy, setDecisionBusy] = useState(false);

  const loadData = useCallback(async () => {
    if (isFamily) return;
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ requestType: 'payment_reversal', pageSize: '50' });
      if (statusFilter) qs.set('status', statusFilter);

      const [aprRes, payRes] = await Promise.all([
        apiRequest<{ items: ApprovalRequestItem[] }>(`/api/finance/approvals?${qs.toString()}`),
        canRequest
          ? apiRequest<{ items: PaymentListItemDto[] }>(
              '/api/finance/payments?status=completed&pageSize=50',
            ).catch(() => ({ items: [] as PaymentListItemDto[] }))
          : Promise.resolve({ items: [] as PaymentListItemDto[] }),
      ]);
      setRequests(aprRes.items);
      setEligiblePayments(payRes.items);
    } catch (err) {
      setError(
        err instanceof ApiClientError ? err.message : 'Unable to load payment reversal requests.',
      );
    } finally {
      setLoading(false);
    }
  }, [isFamily, statusFilter, canRequest]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  async function handleSubmitRequest(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedPaymentId || submitting) return;
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ approvalRequest?: { requestNumber?: string } }>(
        `/api/finance/payments/${selectedPaymentId}/reversal-requests`,
        {
          method: 'POST',
          body: JSON.stringify({ reason: reason.trim() }),
        },
      );
      const reqNum = res.approvalRequest?.requestNumber;
      setNotice(
        reqNum
          ? `Reversal request ${reqNum} submitted. Waiting for independent second-user approval.`
          : 'Reversal request submitted. Waiting for independent second-user approval.',
      );
      setSelectedPaymentId('');
      setReason('');
      await loadData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to submit reversal request.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleConfirmDecision(e: React.FormEvent) {
    e.preventDefault();
    if (!deciding || decisionBusy) return;
    setDecisionBusy(true);
    setError(null);
    setNotice(null);
    try {
      const endpoint =
        deciding.action === 'approve'
          ? `/api/finance/payment-reversals/${deciding.item.id}/approve`
          : `/api/finance/payment-reversals/${deciding.item.id}/reject`;
      const res = await apiRequest<{ status: string }>(endpoint, {
        method: 'POST',
        body: JSON.stringify({ reason: decisionReason.trim() || null }),
      });
      setNotice(
        `Reversal request ${deciding.item.requestNumber} marked ${labelize(res.status)}.`,
      );
      setDeciding(null);
      setDecisionReason('');
      await loadData();
    } catch (err) {
      setError(
        err instanceof ApiClientError ? err.message : 'Unable to process reversal decision.',
      );
    } finally {
      setDecisionBusy(false);
    }
  }

  if (isFamily) {
    return (
      <div className="p-6 bg-white border border-slate-200 rounded-lg text-sm text-slate-600">
        Payment reversal controls are restricted to authorized finance staff.
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Payment Reversals</h2>
          <p className="text-xs text-slate-600 mt-0.5">
            Strict maker/checker control — direct reversals are disabled. Approving executes an
            atomic reversing journal, restores invoice balances, and preserves original receipts.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <select
            aria-label="Filter reversal status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
          >
            <option value="">All statuses</option>
            <option value="pending">Pending Approval</option>
            <option value="approved">Approved</option>
            <option value="executed">Executed (Reversed)</option>
            <option value="rejected">Rejected</option>
            <option value="cancelled">Cancelled</option>
          </select>
          <button
            type="button"
            onClick={() => void loadData()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            Refresh
          </button>
        </div>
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

      {/* Maker Request Form */}
      {canRequest && (
        <form
          onSubmit={handleSubmitRequest}
          className="bg-white border border-slate-200 rounded-lg p-5 space-y-3"
        >
          <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
            <RotateCcw className="w-4 h-4 text-rose-600" aria-hidden="true" />
            Submit Payment Reversal Request
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="rev-payment-select"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Completed payment *
              </label>
              <select
                id="rev-payment-select"
                required
                value={selectedPaymentId}
                onChange={(e) => setSelectedPaymentId(e.target.value)}
                className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md bg-white"
              >
                <option value="">Select completed payment...</option>
                {eligiblePayments.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.receiptNumber} — {p.studentName} ({money(p.amount)}) · {p.paymentDate}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label
                htmlFor="rev-reason-input"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Mandatory reversal reason *
              </label>
              <input
                id="rev-reason-input"
                required
                minLength={3}
                type="text"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="e.g., Bounced cheque or duplicate deposit"
                className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md"
              />
            </div>
          </div>
          <button
            type="submit"
            disabled={submitting || !selectedPaymentId}
            className="px-3 py-1.5 text-xs font-medium text-white bg-rose-700 hover:bg-rose-800 rounded-md disabled:opacity-40"
          >
            {submitting ? 'Submitting...' : 'Submit for Second-User Approval'}
          </button>
        </form>
      )}

      {/* Reversal History Table */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900">Reversal Request History</h3>
          <span className="text-xs font-mono text-slate-500">{requests.length} request(s)</span>
        </div>
        {loading ? (
          <div className="p-6 space-y-2">
            <div className="h-4 bg-slate-100 rounded animate-pulse w-full" />
            <div className="h-4 bg-slate-100 rounded animate-pulse w-2/3" />
          </div>
        ) : requests.length === 0 ? (
          <p className="p-8 text-center text-xs text-slate-500">
            No payment reversal requests found.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Request #</th>
                  <th className="px-4 py-2.5 font-medium">Reason</th>
                  <th className="px-4 py-2.5 font-medium text-right">Amount</th>
                  <th className="px-4 py-2.5 font-medium">Maker / Checker</th>
                  <th className="px-4 py-2.5 font-medium">Status</th>
                  <th className="px-4 py-2.5 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {requests.map((item) => {
                  const isSelf = item.requestedBy === currentUser.id;
                  return (
                    <tr key={item.id} className="hover:bg-slate-50">
                      <td className="px-4 py-2.5">
                        <span className="font-mono font-semibold text-slate-900">
                          {item.requestNumber}
                        </span>
                        <span className="block text-[10px] font-mono text-slate-400">
                          {item.requestedAt.slice(0, 10)}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-slate-700 max-w-xs">
                        {item.reason}
                        {item.decisionReason && (
                          <span className="block text-[10px] text-slate-500 mt-0.5">
                            Note: {item.decisionReason}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono font-semibold tabular-nums text-slate-900">
                        {item.amount ? money(item.amount) : '—'}
                      </td>
                      <td className="px-4 py-2.5 text-[11px] text-slate-600">
                        <span>Req: {item.requestedByName ?? 'Staff'}</span>
                        {item.decidedByName && (
                          <span className="block">Chk: {item.decidedByName}</span>
                        )}
                      </td>
                      <td className="px-4 py-2.5">
                        <span
                          className={`inline-block px-1.5 py-0.5 text-[10px] font-medium uppercase rounded border ${
                            APPROVAL_BADGE[item.status] ?? 'bg-slate-100 text-slate-700 border-slate-200'
                          }`}
                        >
                          {item.status === 'executed' ? 'Reversed (Executed)' : labelize(item.status)}
                        </span>
                        {item.executedAt && (
                          <span className="block text-[10px] font-mono text-slate-400 mt-0.5">
                            {item.executedAt.slice(0, 10)}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap space-x-1.5">
                        {item.status === 'pending' && canDecide && !isSelf && (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setDeciding({ item, action: 'approve' });
                                setDecisionReason('');
                              }}
                              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 rounded hover:bg-emerald-100"
                            >
                              <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                              Approve &amp; Execute
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setDeciding({ item, action: 'reject' });
                                setDecisionReason('');
                              }}
                              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-rose-700 bg-rose-50 border border-rose-200 rounded hover:bg-rose-100"
                            >
                              <XCircle className="w-3 h-3" aria-hidden="true" />
                              Reject
                            </button>
                          </>
                        )}
                        {item.status === 'pending' && isSelf && (
                          <span className="text-[11px] text-amber-700 italic">
                            Awaiting 2nd user
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {deciding && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
        >
          <form
            onSubmit={handleConfirmDecision}
            className="bg-white border border-slate-200 rounded-lg shadow-xl max-w-md w-full p-5 space-y-4"
          >
            <h3 className="text-base font-semibold text-slate-900">
              {deciding.action === 'approve' ? 'Approve & Execute' : 'Reject'} Reversal{' '}
              {deciding.item.requestNumber}
            </h3>
            <p className="text-xs text-slate-600">{deciding.item.reason}</p>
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
                onClick={() => setDeciding(null)}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 rounded-md"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={decisionBusy}
                className={`px-3 py-1.5 text-xs font-medium text-white rounded-md disabled:opacity-50 ${
                  deciding.action === 'approve'
                    ? 'bg-emerald-700 hover:bg-emerald-800'
                    : 'bg-rose-700 hover:bg-rose-800'
                }`}
              >
                {decisionBusy ? 'Processing...' : `Confirm ${labelize(deciding.action)}`}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
