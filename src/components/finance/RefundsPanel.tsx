import { useCallback, useEffect, useState } from 'react';
import { Banknote, CheckCircle2, RefreshCw, XCircle } from 'lucide-react';
import type { AuthenticatedUser } from '../../../shared/schemas/auth.ts';
import { ApiClientError, apiRequest } from '../../lib/api.ts';
import {
  labelize,
  type FinancialAccountItem,
  type PaymentRefundDispositionDto,
  type RefundListItemDto,
} from './types.ts';

interface RefundsPanelProps {
  currentUser: AuthenticatedUser;
  today: string;
  money: (value: string | number) => string;
}

export function RefundsPanel({ currentUser, today, money }: RefundsPanelProps) {
  const isFamily = currentUser.role === 'student' || currentUser.role === 'parent';
  const canRequest =
    !isFamily &&
    (currentUser.role === 'admin' ||
      currentUser.permissions.includes('finance.refund.request') ||
      currentUser.permissions.includes('finance.approvals.request') ||
      currentUser.permissions.includes('finance.payments.refund'));
  const canApprove =
    !isFamily &&
    (currentUser.role === 'admin' ||
      currentUser.permissions.includes('finance.refund.approve') ||
      currentUser.permissions.includes('finance.approvals.decide'));
  const canExecute =
    !isFamily &&
    (currentUser.role === 'admin' ||
      currentUser.permissions.includes('finance.refund.execute') ||
      currentUser.permissions.includes('finance.payments.refund') ||
      currentUser.permissions.includes('finance.accounts.manage'));

  const [items, setItems] = useState<RefundListItemDto[]>([]);
  const [total, setTotal] = useState(0);
  const [statusFilter, setStatusFilter] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [accounts, setAccounts] = useState<FinancialAccountItem[]>([]);

  // Request form
  const [studentId, setStudentId] = useState('');
  const [sourceType, setSourceType] = useState<
    'unallocated_payment' | 'payment_allocation' | 'wallet_credit'
  >('unallocated_payment');
  const [paymentId, setPaymentId] = useState('');
  const [sourceReferenceId, setSourceReferenceId] = useState('');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [disposition, setDisposition] = useState<PaymentRefundDispositionDto | null>(null);

  // Dialogs
  const [rejecting, setRejecting] = useState<RefundListItemDto | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [executing, setExecuting] = useState<RefundListItemDto | null>(null);
  const [payoutAccountId, setPayoutAccountId] = useState('');
  const [payoutDate, setPayoutDate] = useState(today);
  const [externalRef, setExternalRef] = useState('');

  const loadRefunds = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ pageSize: '50' });
      if (statusFilter) qs.set('status', statusFilter);
      const res = await apiRequest<{ items: RefundListItemDto[]; total: number }>(
        `/api/finance/refunds?${qs.toString()}`,
      );
      setItems(res.items);
      setTotal(res.total);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load refunds.');
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    void loadRefunds();
    if (canExecute) {
      void apiRequest<{ accounts?: FinancialAccountItem[]; items?: FinancialAccountItem[] }>(
        '/api/finance/accounts',
      )
        .then((res) => {
          const all = res.accounts ?? res.items ?? [];
          setAccounts(all.filter((a) => a.status === 'active'));
        })
        .catch(() => setAccounts([]));
    }
  }, [loadRefunds, canExecute]);

  async function inspectDisposition() {
    if (!paymentId.trim()) return;
    setError(null);
    try {
      const res = await apiRequest<PaymentRefundDispositionDto>(
        `/api/finance/payments/${paymentId.trim()}/refund-disposition`,
      );
      setDisposition(res);
      setStudentId(res.studentId);
      if (sourceType === 'unallocated_payment') {
        setSourceReferenceId(res.paymentId);
      }
    } catch (err) {
      setDisposition(null);
      setError(err instanceof ApiClientError ? err.message : 'Unable to inspect payment disposition.');
    }
  }

  async function handleCreateRefund(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ refundNumber: string }>('/api/finance/refunds', {
        method: 'POST',
        body: JSON.stringify({
          studentId: studentId.trim(),
          paymentId: sourceType === 'wallet_credit' ? null : paymentId.trim(),
          sourceType,
          sourceReferenceId: sourceReferenceId.trim(),
          amount,
          reason: reason.trim(),
          idempotencyKey: `rfd-${Date.now()}-${studentId.trim().slice(0, 8)}`,
        }),
      });
      setNotice(`Refund request ${res.refundNumber} submitted for independent approval.`);
      setAmount('');
      setReason('');
      await loadRefunds();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to submit refund request.');
    }
  }

  async function handleApprove(item: RefundListItemDto) {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/finance/refunds/${item.id}/approve`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'Approved after source verification' }),
      });
      setNotice(
        `Refund ${item.refundNumber} approved and reserved in Refunds Payable (2300). Ready for separate payout execution.`,
      );
      await loadRefunds();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to approve refund.');
    }
  }

  async function handleRejectSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!rejecting) return;
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/finance/refunds/${rejecting.id}/reject`, {
        method: 'POST',
        body: JSON.stringify({ reason: rejectReason.trim() }),
      });
      setNotice(`Refund ${rejecting.refundNumber} rejected.`);
      setRejecting(null);
      setRejectReason('');
      await loadRefunds();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to reject refund.');
    }
  }

  async function handleExecuteSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!executing) return;
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ payoutJournalEntryNumber: string }>(
        `/api/finance/refunds/${executing.id}/execute`,
        {
          method: 'POST',
          body: JSON.stringify({
            payoutFinancialAccountId: payoutAccountId,
            payoutDate,
            externalReference: externalRef.trim() || null,
          }),
        },
      );
      setNotice(
        `Refund ${executing.refundNumber} paid out successfully (Journal ${res.payoutJournalEntryNumber}).`,
      );
      setExecuting(null);
      setExternalRef('');
      await loadRefunds();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to execute refund payout.');
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Refund Management</h2>
          <p className="text-xs text-slate-600">
            Two-step control: independent approval reserves funds in Refunds Payable (2300); separate payout execution posts the Cash/Bank/MFS outflow.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
          >
            <option value="">All statuses</option>
            <option value="pending_approval">Pending Approval</option>
            <option value="approved">Approved (Awaiting Payout)</option>
            <option value="paid">Paid</option>
            <option value="rejected">Rejected</option>
            <option value="cancelled">Cancelled</option>
          </select>
          <button
            type="button"
            onClick={() => void loadRefunds()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
          >
            <RefreshCw className="w-3.5 h-3.5" />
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

      {canRequest && (
        <form
          onSubmit={handleCreateRefund}
          className="bg-white border border-slate-200 rounded-lg p-4 space-y-3"
        >
          <h3 className="text-sm font-semibold text-slate-900">Submit Refund Request</h3>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <select
              value={sourceType}
              onChange={(e) =>
                setSourceType(
                  e.target.value as 'unallocated_payment' | 'payment_allocation' | 'wallet_credit',
                )
              }
              className="px-3 py-1.5 text-sm border border-slate-300 rounded-md bg-white"
            >
              <option value="unallocated_payment">Unallocated Payment</option>
              <option value="payment_allocation">Payment Allocation</option>
              <option value="wallet_credit">Wallet Credit Balance</option>
            </select>
            <input
              required
              type="text"
              value={studentId}
              onChange={(e) => setStudentId(e.target.value)}
              placeholder="Student UUID"
              className="px-3 py-1.5 text-sm font-mono border border-slate-300 rounded-md"
            />
            <div className="flex gap-1.5">
              <input
                required={sourceType !== 'wallet_credit'}
                type="text"
                value={paymentId}
                onChange={(e) => setPaymentId(e.target.value)}
                placeholder={sourceType === 'wallet_credit' ? 'Payment UUID (optional)' : 'Payment UUID'}
                className="flex-1 px-3 py-1.5 text-sm font-mono border border-slate-300 rounded-md"
              />
              {sourceType !== 'wallet_credit' && (
                <button
                  type="button"
                  onClick={() => void inspectDisposition()}
                  className="px-2.5 py-1.5 text-xs font-medium text-indigo-700 bg-indigo-50 border border-indigo-200 rounded-md hover:bg-indigo-100"
                >
                  Check
                </button>
              )}
            </div>
          </div>

          {disposition && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs bg-slate-50 border border-slate-200 rounded p-2.5">
              <span>Paid: <strong className="font-mono">{money(disposition.paymentAmount)}</strong></span>
              <span>Unallocated: <strong className="font-mono">{money(disposition.unallocatedAmount)}</strong></span>
              <span>Prior Refunds: <strong className="font-mono">{money(disposition.previousPaidRefunds)}</strong></span>
              <span>Remaining: <strong className="font-mono text-indigo-700">{money(disposition.remainingRefundableAmount)}</strong></span>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <input
              required
              type="text"
              value={sourceReferenceId}
              onChange={(e) => setSourceReferenceId(e.target.value)}
              placeholder="Source Reference UUID"
              className="px-3 py-1.5 text-sm font-mono border border-slate-300 rounded-md"
            />
            <input
              required
              type="number"
              step="0.01"
              min="0.01"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="Refund Amount"
              className="px-3 py-1.5 text-sm border border-slate-300 rounded-md"
            />
            <input
              required
              minLength={3}
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Mandatory refund reason"
              className="px-3 py-1.5 text-sm border border-slate-300 rounded-md"
            />
          </div>

          <button
            type="submit"
            className="px-3 py-1.5 text-xs font-medium text-white bg-indigo-600 rounded-md hover:bg-indigo-700"
          >
            Submit Refund Request
          </button>
        </form>
      )}

      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900">Refund Requests & History</h3>
          <span className="text-xs font-mono text-slate-500">{total} total</span>
        </div>

        {loading ? (
          <p className="p-6 text-sm text-slate-500">Loading refunds...</p>
        ) : items.length === 0 ? (
          <p className="p-6 text-xs text-slate-500">No refund records found.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-2 font-medium">Refund #</th>
                  <th className="px-4 py-2 font-medium">Student</th>
                  <th className="px-4 py-2 font-medium">Source</th>
                  <th className="px-4 py-2 font-medium text-right">Amount</th>
                  <th className="px-4 py-2 font-medium">Status</th>
                  <th className="px-4 py-2 font-medium">Maker / Checker</th>
                  {!isFamily && <th className="px-4 py-2 font-medium text-right">Actions</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.map((r) => {
                  const isSelf = r.requestedBy === currentUser.id;
                  return (
                    <tr key={r.id}>
                      <td className="px-4 py-2.5 font-mono font-semibold text-slate-900">
                        {r.refundNumber}
                        {r.receiptNumber && (
                          <span className="block text-[10px] font-normal text-slate-400">
                            {r.receiptNumber}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-2.5">
                        <span className="font-medium text-slate-900">{r.studentName}</span>
                        <span className="block text-[10px] font-mono text-slate-400">
                          {r.studentCode}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-slate-600">
                        {labelize(r.sourceType)}
                        <span className="block text-[10px] text-slate-400 truncate max-w-[160px]">
                          {r.refundReason}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono font-semibold tabular-nums text-slate-900">
                        {money(r.refundAmount)}
                      </td>
                      <td className="px-4 py-2.5">
                        <span
                          className={`inline-block px-1.5 py-0.5 text-[10px] font-medium uppercase rounded border ${
                            r.refundStatus === 'paid'
                              ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                              : r.refundStatus === 'approved'
                                ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
                                : r.refundStatus === 'rejected' || r.refundStatus === 'cancelled'
                                  ? 'bg-rose-50 text-rose-800 border-rose-200'
                                  : 'bg-amber-50 text-amber-800 border-amber-200'
                          }`}
                        >
                          {labelize(r.refundStatus)}
                        </span>
                        {r.payoutAccountCode && (
                          <span className="block text-[10px] font-mono text-slate-400 mt-0.5">
                            {r.payoutAccountCode}
                            {r.payoutAccountMasked ? ` · ${r.payoutAccountMasked}` : ''}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-[11px] text-slate-600">
                        <span>Req: {r.requestedByName || 'Staff'}</span>
                        {r.approvedByName && (
                          <span className="block">Chk: {r.approvedByName}</span>
                        )}
                        {r.paidByName && <span className="block">Paid: {r.paidByName}</span>}
                      </td>
                      {!isFamily && (
                        <td className="px-4 py-2.5 text-right whitespace-nowrap space-x-1.5">
                          {r.refundStatus === 'pending_approval' && canApprove && !isSelf && (
                            <>
                              <button
                                type="button"
                                onClick={() => void handleApprove(r)}
                                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 rounded hover:bg-emerald-100"
                              >
                                <CheckCircle2 className="w-3 h-3" /> Approve
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setRejecting(r);
                                  setRejectReason('');
                                }}
                                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-rose-700 bg-rose-50 border border-rose-200 rounded hover:bg-rose-100"
                              >
                                <XCircle className="w-3 h-3" /> Reject
                              </button>
                            </>
                          )}
                          {r.refundStatus === 'pending_approval' && isSelf && (
                            <span className="text-[11px] text-slate-400 italic">Awaiting 2nd user</span>
                          )}
                          {r.refundStatus === 'approved' && canExecute && (
                            <button
                              type="button"
                              onClick={() => {
                                setExecuting(r);
                                setPayoutAccountId(accounts[0]?.id ?? '');
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-white bg-indigo-600 rounded hover:bg-indigo-700"
                            >
                              <Banknote className="w-3 h-3" /> Execute Payout
                            </button>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {rejecting && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleRejectSubmit}
            className="bg-white border border-slate-200 rounded-lg shadow-xl max-w-md w-full p-5 space-y-4"
          >
            <h3 className="text-base font-semibold text-slate-900">
              Reject Refund {rejecting.refundNumber}
            </h3>
            <textarea
              required
              minLength={3}
              rows={3}
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="Mandatory rejection reason..."
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRejecting(null)}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 rounded-md"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-3 py-1.5 text-xs font-medium text-white bg-rose-600 rounded-md"
              >
                Confirm Reject
              </button>
            </div>
          </form>
        </div>
      )}

      {executing && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleExecuteSubmit}
            className="bg-white border border-slate-200 rounded-lg shadow-xl max-w-md w-full p-5 space-y-4"
          >
            <h3 className="text-base font-semibold text-slate-900">
              Execute Refund Payout ({executing.refundNumber})
            </h3>
            <p className="text-xs text-slate-600">
              Posts <strong>DR 2300 Refunds Payable / CR Selected Account</strong> for{' '}
              <strong className="font-mono">{money(executing.refundAmount)}</strong>.
            </p>
            <select
              required
              value={payoutAccountId}
              onChange={(e) => setPayoutAccountId(e.target.value)}
              className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md bg-white"
            >
              <option value="">Select active cash/bank/MFS payout account...</option>
              {accounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.code} — {acc.name} (Bal: {money(acc.currentBalance)})
                </option>
              ))}
            </select>
            <input
              required
              type="date"
              value={payoutDate}
              onChange={(e) => setPayoutDate(e.target.value)}
              className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md"
            />
            <input
              type="text"
              value={externalRef}
              onChange={(e) => setExternalRef(e.target.value)}
              placeholder="External cheque/bank/MFS reference (optional)"
              className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setExecuting(null)}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 rounded-md"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-3 py-1.5 text-xs font-medium text-white bg-indigo-600 rounded-md"
              >
                Confirm Payout Execution
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
