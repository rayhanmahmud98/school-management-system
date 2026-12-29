import { useCallback, useEffect, useState } from 'react';
import {
  Eye,
  FileText,
  RefreshCw,
  RotateCcw,
  Search,
  Split,
  X,
} from 'lucide-react';
import type { AuthenticatedUser } from '../../../shared/schemas/auth.ts';
import {
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
} from '../../../shared/schemas/finance.ts';
import { ApiClientError, apiRequest } from '../../lib/api.ts';
import {
  labelize,
  type FinancialAccountItem,
  type OutstandingInvoiceDto,
  type PaymentDetailDto,
  type PaymentListItemDto,
  type RefundListItemDto,
} from './types.ts';

interface PaymentHistoryPanelProps {
  currentUser: AuthenticatedUser;
  today: string;
  money: (value: string | number) => string;
  onOpenReceipts: (paymentId: string) => void;
}

const STATUS_BADGE: Record<string, string> = {
  completed: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  partially_refunded: 'bg-amber-50 text-amber-800 border-amber-200',
  refunded: 'bg-slate-100 text-slate-700 border-slate-300',
  reversed: 'bg-rose-50 text-rose-800 border-rose-200',
};

export function PaymentHistoryPanel({
  currentUser,
  today,
  money,
  onOpenReceipts,
}: PaymentHistoryPanelProps) {
  const isFamily = currentUser.role === 'student' || currentUser.role === 'parent';
  const canReadAccounts =
    !isFamily &&
    (currentUser.role === 'admin' || currentUser.permissions.includes('finance.accounts.read'));
  const canRecord =
    !isFamily &&
    (currentUser.role === 'admin' || currentUser.permissions.includes('finance.payments.record'));
  const canRequestReversal =
    !isFamily &&
    (currentUser.role === 'admin' ||
      currentUser.permissions.includes('finance.payments.refund') ||
      currentUser.permissions.includes('finance.approvals.request'));

  const [items, setItems] = useState<PaymentListItemDto[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [accounts, setAccounts] = useState<FinancialAccountItem[]>([]);

  // Filters
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [methodFilter, setMethodFilter] = useState('');
  const [accountFilter, setAccountFilter] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [minAmount, setMinAmount] = useState('');
  const [maxAmount, setMaxAmount] = useState('');

  // Detail Modal
  const [detail, setDetail] = useState<PaymentDetailDto | null>(null);
  const [detailRefunds, setDetailRefunds] = useState<RefundListItemDto[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);

  // Reversal request inside detail
  const [reversingId, setReversingId] = useState<string | null>(null);
  const [reversalReason, setReversalReason] = useState('');
  const [submittingReversal, setSubmittingReversal] = useState(false);

  // Post-hoc allocation for unallocated GL-posted payments
  const [allocInvoices, setAllocInvoices] = useState<OutstandingInvoiceDto[]>([]);
  const [allocInvoiceId, setAllocInvoiceId] = useState('');
  const [allocAmount, setAllocAmount] = useState('');
  const [allocBusy, setAllocBusy] = useState(false);

  const loadPayments = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ page: String(page), pageSize: '20' });
      if (search.trim()) qs.set('search', search.trim());
      if (statusFilter) qs.set('status', statusFilter);
      if (methodFilter) qs.set('paymentMethod', methodFilter);
      if (!isFamily && accountFilter) qs.set('financialAccountId', accountFilter);
      if (fromDate) qs.set('from', fromDate);
      if (toDate) qs.set('to', toDate);
      if (minAmount.trim()) qs.set('minAmount', minAmount.trim());
      if (maxAmount.trim()) qs.set('maxAmount', maxAmount.trim());

      const res = await apiRequest<{
        total: number;
        page: number;
        pageSize: number;
        items: PaymentListItemDto[];
      }>(`/api/finance/payments?${qs.toString()}`);
      setItems(res.items);
      setTotal(res.total);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load payment history.');
    } finally {
      setLoading(false);
    }
  }, [page, search, statusFilter, methodFilter, accountFilter, fromDate, toDate, minAmount, maxAmount, isFamily]);

  useEffect(() => {
    void loadPayments();
  }, [loadPayments]);

  useEffect(() => {
    if (canReadAccounts) {
      void apiRequest<{ items?: FinancialAccountItem[] }>('/api/finance/accounts')
        .then((res) => setAccounts(res.items ?? []))
        .catch(() => setAccounts([]));
    }
  }, [canReadAccounts]);

  async function openDetail(paymentId: string) {
    setDetailLoading(true);
    setError(null);
    setNotice(null);
    setAllocInvoiceId('');
    setAllocAmount('');
    try {
      const [payRes, refRes] = await Promise.all([
        apiRequest<PaymentDetailDto>(`/api/finance/payments/${paymentId}`),
        apiRequest<{ items?: RefundListItemDto[] }>(
          `/api/finance/refunds?paymentId=${paymentId}&pageSize=50`,
        ).catch(() => ({ items: [] as RefundListItemDto[] })),
      ]);
      setDetail(payRes);
      setDetailRefunds(refRes.items ?? []);

      if (
        canRecord &&
        payRes.payment.accountingStatus === 'gl_posted' &&
        Number(payRes.balanceSummary.unallocatedAmount) > 0 &&
        payRes.payment.status !== 'reversed'
      ) {
        const invRes = await apiRequest<{ invoices: OutstandingInvoiceDto[] }>(
          `/api/finance/students/${payRes.payment.studentId}/outstanding-invoices`,
        ).catch(() => ({ invoices: [] as OutstandingInvoiceDto[] }));
        setAllocInvoices((invRes.invoices ?? []).filter((i) => i.isGlRecognized));
      } else {
        setAllocInvoices([]);
      }
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load payment details.');
    } finally {
      setDetailLoading(false);
    }
  }

  async function handleRequestReversal(e: React.FormEvent) {
    e.preventDefault();
    if (!reversingId || submittingReversal) return;
    setSubmittingReversal(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ approvalRequest?: { requestNumber?: string } }>(
        `/api/finance/payments/${reversingId}/reversal-requests`,
        {
          method: 'POST',
          body: JSON.stringify({ reason: reversalReason.trim() }),
        },
      );
      const num = res.approvalRequest?.requestNumber;
      setNotice(
        num
          ? `Payment reversal request ${num} submitted for independent second-user approval.`
          : 'Payment reversal request submitted for independent second-user approval.',
      );
      setReversingId(null);
      setReversalReason('');
      if (detail?.payment.id === reversingId) {
        await openDetail(reversingId);
      }
      await loadPayments();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to submit reversal request.');
    } finally {
      setSubmittingReversal(false);
    }
  }

  async function handlePostHocAllocate(e: React.FormEvent) {
    e.preventDefault();
    if (!detail || !allocInvoiceId || !allocAmount || allocBusy) return;
    setAllocBusy(true);
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/finance/payments/${detail.payment.id}/allocations`, {
        method: 'POST',
        body: JSON.stringify({
          allocationDate: today,
          idempotencyKey: `alloc-${detail.payment.id.slice(0, 8)}-${Date.now()}`,
          allocations: [{ invoiceId: allocInvoiceId, amount: allocAmount }],
        }),
      });
      setNotice('Allocation applied and journal posted.');
      await openDetail(detail.payment.id);
      await loadPayments();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to allocate payment.');
    } finally {
      setAllocBusy(false);
    }
  }

  function resetFilters() {
    setSearch('');
    setStatusFilter('');
    setMethodFilter('');
    setAccountFilter('');
    setFromDate('');
    setToDate('');
    setMinAmount('');
    setMaxAmount('');
    setPage(1);
  }

  const totalPages = Math.max(1, Math.ceil(total / 20));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            {isFamily ? 'My Payment History' : 'Payment History & Details'}
          </h2>
          <p className="text-xs text-slate-600 mt-0.5">
            Search and inspect confirmed payments, category allocations, unallocated balances,
            wallet credits, refund history, and dual receipts.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadPayments()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
        >
          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
          Refresh
        </button>
      </div>

      {/* Filters */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
            <input
              type="text"
              aria-label="Search payments"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Receipt #, student, or ref..."
              className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-md focus:ring-2 focus:ring-indigo-500"
            />
          </div>
          <select
            aria-label="Filter by payment status"
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setPage(1);
            }}
            className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
          >
            <option value="">All statuses</option>
            {PAYMENT_STATUSES.map((s) => (
              <option key={s} value={s}>
                {labelize(s)}
              </option>
            ))}
          </select>
          <select
            aria-label="Filter by payment method"
            value={methodFilter}
            onChange={(e) => {
              setMethodFilter(e.target.value);
              setPage(1);
            }}
            className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
          >
            <option value="">All methods</option>
            {PAYMENT_METHODS.map((m) => (
              <option key={m} value={m}>
                {labelize(m)}
              </option>
            ))}
          </select>
          {!isFamily && (
            <select
              aria-label="Filter by financial account"
              value={accountFilter}
              onChange={(e) => {
                setAccountFilter(e.target.value);
                setPage(1);
              }}
              className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
            >
              <option value="">All accounts</option>
              {accounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.code} — {acc.name}
                  {acc.accountNumberMasked ? ` (${acc.accountNumberMasked})` : ''}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 items-center">
          <input
            type="date"
            aria-label="From date"
            value={fromDate}
            onChange={(e) => {
              setFromDate(e.target.value);
              setPage(1);
            }}
            className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md"
          />
          <input
            type="date"
            aria-label="To date"
            value={toDate}
            onChange={(e) => {
              setToDate(e.target.value);
              setPage(1);
            }}
            className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md"
          />
          <input
            type="number"
            step="0.01"
            min="0"
            aria-label="Minimum amount"
            value={minAmount}
            onChange={(e) => {
              setMinAmount(e.target.value);
              setPage(1);
            }}
            placeholder="Min amount"
            className="px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-md"
          />
          <input
            type="number"
            step="0.01"
            min="0"
            aria-label="Maximum amount"
            value={maxAmount}
            onChange={(e) => {
              setMaxAmount(e.target.value);
              setPage(1);
            }}
            placeholder="Max amount"
            className="px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-md"
          />
          <button
            type="button"
            onClick={resetFilters}
            className="px-2.5 py-1.5 text-xs font-medium text-slate-600 bg-slate-50 border border-slate-200 rounded-md hover:bg-slate-100"
          >
            Clear filters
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

      {/* Table */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900">Payments</h3>
          <span className="text-xs font-mono text-slate-500 tabular-nums">{total} total</span>
        </div>

        {loading ? (
          <div className="p-6 space-y-2">
            <div className="h-4 bg-slate-100 rounded animate-pulse w-full" />
            <div className="h-4 bg-slate-100 rounded animate-pulse w-5/6" />
            <div className="h-4 bg-slate-100 rounded animate-pulse w-4/6" />
          </div>
        ) : items.length === 0 ? (
          <p className="p-8 text-center text-xs text-slate-500">
            No payments match the selected filters.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Receipt / Date</th>
                  <th className="px-4 py-2.5 font-medium">Student</th>
                  <th className="px-4 py-2.5 font-medium">Method / Account</th>
                  <th className="px-4 py-2.5 font-medium text-right">Amount</th>
                  <th className="px-4 py-2.5 font-medium text-right">Unallocated / Wallet</th>
                  <th className="px-4 py-2.5 font-medium">Status</th>
                  <th className="px-4 py-2.5 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.map((p) => (
                  <tr key={p.id} className="hover:bg-slate-50">
                    <td className="px-4 py-2.5">
                      <span className="font-mono font-semibold text-slate-900">
                        {p.receiptNumber}
                      </span>
                      <span className="block text-[11px] font-mono text-slate-500">
                        {p.paymentDate}
                      </span>
                    </td>
                    <td className="px-4 py-2.5">
                      <span className="font-medium text-slate-900">{p.studentName}</span>
                      <span className="block text-[10px] font-mono text-slate-500">
                        {p.studentCode}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-slate-700">
                      {labelize(p.paymentMethod)}
                      {!isFamily && p.financialAccountName && (
                        <span className="block text-[10px] text-slate-500">
                          {p.financialAccountCode ? `${p.financialAccountCode} · ` : ''}
                          {p.financialAccountName}
                          {p.financialAccountMasked ? ` (${p.financialAccountMasked})` : ''}
                        </span>
                      )}
                      {p.referenceNumber && (
                        <span className="block text-[10px] font-mono text-slate-400">
                          Ref: {p.referenceNumber}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono font-semibold tabular-nums text-slate-900">
                      {money(p.amount)}
                      <span className="block text-[10px] font-normal text-slate-500">
                        Alloc: {money(p.allocatedAmount)}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-700">
                      {money(p.unallocatedAmount)}
                      {Number(p.creditedToWalletAmount) > 0 && (
                        <span className="block text-[10px] text-indigo-700">
                          Wallet: {money(p.creditedToWalletAmount)}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2.5">
                      <span
                        className={`inline-block px-1.5 py-0.5 text-[10px] font-medium uppercase rounded border ${
                          STATUS_BADGE[p.status] ?? 'bg-slate-100 text-slate-700 border-slate-200'
                        }`}
                      >
                        {labelize(p.status)}
                      </span>
                      <span className="block text-[10px] text-slate-400 mt-0.5">
                        {p.accountingStatus === 'gl_posted' ? 'GL posted' : 'Legacy'}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-right whitespace-nowrap space-x-1.5">
                      <button
                        type="button"
                        onClick={() => void openDetail(p.id)}
                        className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-indigo-700 bg-indigo-50 border border-indigo-200 rounded hover:bg-indigo-100"
                      >
                        <Eye className="w-3 h-3" aria-hidden="true" />
                        Details
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenReceipts(p.id)}
                        className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-700 bg-white border border-slate-300 rounded hover:bg-slate-50"
                      >
                        <FileText className="w-3 h-3" aria-hidden="true" />
                        Receipts
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {totalPages > 1 && (
          <div className="px-4 py-2.5 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
            <span>
              Page {page} of {totalPages}
            </span>
            <div className="flex gap-1.5">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="px-2.5 py-1 border border-slate-300 rounded disabled:opacity-40"
              >
                Prev
              </button>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="px-2.5 py-1 border border-slate-300 rounded disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Payment Details Modal */}
      {(detailLoading || detail) && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 overflow-y-auto"
        >
          <div className="bg-white border border-slate-200 rounded-lg shadow-xl max-w-3xl w-full max-h-[90vh] overflow-y-auto p-6 space-y-5">
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  {detail ? `Payment Details — ${detail.payment.receiptNumber}` : 'Loading payment...'}
                </h3>
                {detail && (
                  <p className="text-xs text-slate-500 mt-0.5">
                    {detail.payment.studentName} ({detail.payment.studentCode}) ·{' '}
                    {detail.payment.paymentDate} · {labelize(detail.payment.status)}
                  </p>
                )}
              </div>
              <button
                type="button"
                aria-label="Close payment details"
                onClick={() => {
                  setDetail(null);
                  setDetailRefunds([]);
                }}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>

            {detailLoading || !detail ? (
              <p className="text-sm text-slate-500">Loading payment breakdown...</p>
            ) : (
              <>
                {/* Disposition Summary */}
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
                  <div className="bg-slate-50 border border-slate-200 rounded p-2.5">
                    <span className="text-slate-500 block">Paid</span>
                    <span className="font-mono font-bold tabular-nums text-slate-900">
                      {money(detail.balanceSummary.paymentAmount)}
                    </span>
                  </div>
                  <div className="bg-slate-50 border border-slate-200 rounded p-2.5">
                    <span className="text-slate-500 block">Allocated</span>
                    <span className="font-mono font-semibold tabular-nums text-emerald-700">
                      {money(detail.balanceSummary.allocatedAmount)}
                    </span>
                  </div>
                  <div className="bg-slate-50 border border-slate-200 rounded p-2.5">
                    <span className="text-slate-500 block">Unallocated</span>
                    <span className="font-mono font-semibold tabular-nums text-slate-800">
                      {money(detail.balanceSummary.unallocatedAmount)}
                    </span>
                  </div>
                  <div className="bg-slate-50 border border-slate-200 rounded p-2.5">
                    <span className="text-slate-500 block">Wallet Credit</span>
                    <span className="font-mono font-semibold tabular-nums text-indigo-700">
                      {money(detail.balanceSummary.creditedToWalletAmount)}
                    </span>
                  </div>
                  <div className="bg-slate-50 border border-slate-200 rounded p-2.5">
                    <span className="text-slate-500 block">Refunded</span>
                    <span className="font-mono font-semibold tabular-nums text-rose-700">
                      {money(detail.balanceSummary.refundedAmount)}
                    </span>
                  </div>
                </div>

                {/* Metadata Grid */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs bg-slate-50 border border-slate-200 rounded-md p-3.5">
                  <div>
                    <span className="text-slate-500">Method:</span>{' '}
                    <strong className="text-slate-900">{labelize(detail.payment.paymentMethod)}</strong>
                  </div>
                  <div>
                    <span className="text-slate-500">Source:</span>{' '}
                    <span className="text-slate-900">{labelize(detail.payment.paymentSource)}</span>
                  </div>
                  <div>
                    <span className="text-slate-500">Payer:</span>{' '}
                    <span className="text-slate-900">
                      {detail.payment.payerName || '—'}
                      {detail.payment.payerRelation ? ` (${detail.payment.payerRelation})` : ''}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500">Reference #:</span>{' '}
                    <span className="font-mono text-slate-900">
                      {detail.payment.referenceNumber || '—'}
                    </span>
                  </div>
                  {!isFamily && (
                    <>
                      <div>
                        <span className="text-slate-500">Financial Account:</span>{' '}
                        <span className="text-slate-900">
                          {detail.payment.financialAccountCode
                            ? `${detail.payment.financialAccountCode} — ${detail.payment.financialAccountName}`
                            : 'Legacy / None'}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500">Journal Ref:</span>{' '}
                        <span className="font-mono text-slate-900">
                          {detail.payment.journalEntryNumber || 'Not GL-posted'}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500">Received By:</span>{' '}
                        <span className="text-slate-900">{detail.payment.receivedByName || '—'}</span>
                      </div>
                    </>
                  )}
                  {detail.payment.notes && (
                    <div className="sm:col-span-2">
                      <span className="text-slate-500">Notes:</span>{' '}
                      <span className="text-slate-800">{detail.payment.notes}</span>
                    </div>
                  )}
                  {detail.payment.status === 'reversed' && detail.payment.reversalReason && (
                    <div className="sm:col-span-2 text-rose-800 bg-rose-50 border border-rose-200 rounded p-2">
                      <strong>Reversed:</strong> {detail.payment.reversalReason}
                    </div>
                  )}
                </div>

                {/* Allocation Breakdown */}
                <div className="space-y-2">
                  <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                    Allocations &amp; Category Breakdown
                  </h4>
                  {detail.allocations.length === 0 ? (
                    <p className="text-xs text-slate-500 border border-slate-200 rounded p-3">
                      No Stage 6C allocation rows recorded for this payment.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {detail.allocations.map((alloc) => (
                        <div key={alloc.id} className="border border-slate-200 rounded-md overflow-hidden">
                          <div className="px-3 py-2 bg-slate-50 flex flex-wrap items-center justify-between gap-2 text-xs">
                            <span className="font-medium text-slate-800">
                              {alloc.allocationDate} · {labelize(alloc.sourceType)} ·{' '}
                              <span
                                className={
                                  alloc.status === 'reversed' ? 'text-rose-700' : 'text-emerald-700'
                                }
                              >
                                {labelize(alloc.status)}
                              </span>
                            </span>
                            <span className="font-mono font-semibold text-slate-900">
                              {money(alloc.totalAllocatedAmount)}
                              {!isFamily && alloc.journalEntryNumber
                                ? ` · ${alloc.journalEntryNumber}`
                                : ''}
                            </span>
                          </div>
                          <div className="divide-y divide-slate-100 text-[11px]">
                            {alloc.items.map((item) => (
                              <div
                                key={item.id}
                                className="px-3 py-1.5 flex items-center justify-between gap-2"
                              >
                                <span>
                                  <span className="font-mono font-medium text-slate-800">
                                    {item.invoiceNumber}
                                  </span>{' '}
                                  · {item.feeCategoryName ?? 'Uncategorized'} — {item.description}
                                </span>
                                <span className="font-mono tabular-nums text-slate-900">
                                  {money(item.allocatedAmount)}
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Post-hoc Allocation Form for Unallocated GL Payments */}
                {canRecord &&
                  detail.payment.accountingStatus === 'gl_posted' &&
                  detail.payment.status !== 'reversed' &&
                  Number(detail.balanceSummary.unallocatedAmount) > 0 &&
                  allocInvoices.length > 0 && (
                    <form
                      onSubmit={handlePostHocAllocate}
                      className="bg-indigo-50/60 border border-indigo-200 rounded-md p-3.5 space-y-2.5 text-xs"
                    >
                      <p className="font-semibold text-indigo-900 flex items-center gap-1.5">
                        <Split className="w-3.5 h-3.5" aria-hidden="true" />
                        Allocate Remaining Unallocated Balance (
                        {money(detail.balanceSummary.unallocatedAmount)})
                      </p>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                        <select
                          required
                          value={allocInvoiceId}
                          onChange={(e) => setAllocInvoiceId(e.target.value)}
                          className="px-2.5 py-1.5 border border-slate-300 rounded bg-white sm:col-span-2"
                        >
                          <option value="">Select GL-recognized invoice...</option>
                          {allocInvoices.map((inv) => (
                            <option key={inv.id} value={inv.id}>
                              {inv.invoiceNumber} ({inv.billingPeriod}) — Due{' '}
                              {money(inv.balanceAmount)}
                            </option>
                          ))}
                        </select>
                        <input
                          required
                          type="number"
                          step="0.01"
                          min="0.01"
                          max={detail.balanceSummary.unallocatedAmount}
                          value={allocAmount}
                          onChange={(e) => setAllocAmount(e.target.value)}
                          placeholder="Amount"
                          className="px-2.5 py-1.5 font-mono border border-slate-300 rounded bg-white"
                        />
                      </div>
                      <button
                        type="submit"
                        disabled={allocBusy}
                        className="px-3 py-1.5 font-medium text-white bg-indigo-600 rounded hover:bg-indigo-700 disabled:opacity-50"
                      >
                        {allocBusy ? 'Allocating...' : 'Apply Allocation'}
                      </button>
                    </form>
                  )}

                {/* Refund History */}
                <div className="space-y-2">
                  <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                    Refund History
                  </h4>
                  {detailRefunds.length === 0 ? (
                    <p className="text-xs text-slate-500">No refunds linked to this payment.</p>
                  ) : (
                    <div className="border border-slate-200 rounded-md divide-y divide-slate-100 text-xs">
                      {detailRefunds.map((r) => (
                        <div key={r.id} className="px-3 py-2 flex flex-wrap justify-between gap-2">
                          <span>
                            <span className="font-mono font-semibold text-slate-900">
                              {r.refundNumber}
                            </span>{' '}
                            · {labelize(r.sourceType)} · {labelize(r.refundStatus)}
                          </span>
                          <span className="font-mono font-semibold text-slate-900">
                            {money(r.refundAmount)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Action Footer */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-200">
                  <button
                    type="button"
                    onClick={() => {
                      const id = detail.payment.id;
                      setDetail(null);
                      onOpenReceipts(id);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-indigo-600 rounded-md hover:bg-indigo-700"
                  >
                    <FileText className="w-3.5 h-3.5" aria-hidden="true" />
                    Open Receipts
                  </button>

                  {canRequestReversal && detail.payment.status === 'completed' && (
                    <button
                      type="button"
                      onClick={() => {
                        setReversingId(detail.payment.id);
                        setReversalReason('');
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-rose-700 bg-rose-50 border border-rose-200 rounded-md hover:bg-rose-100"
                    >
                      <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                      Request Reversal (Approval Required)
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Reversal Request Modal */}
      {reversingId && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-[60] bg-slate-900/50 flex items-center justify-center p-4"
        >
          <form
            onSubmit={handleRequestReversal}
            className="bg-white border border-slate-200 rounded-lg shadow-xl max-w-md w-full p-5 space-y-4"
          >
            <h3 className="text-base font-semibold text-slate-900">Request Payment Reversal</h3>
            <p className="text-xs text-slate-600">
              Submits a maker/checker approval request. Reversal only executes after a second
              distinct authorized user approves it. Original receipts are preserved permanently.
            </p>
            <textarea
              required
              minLength={3}
              rows={3}
              aria-label="Mandatory reversal reason"
              value={reversalReason}
              onChange={(e) => setReversalReason(e.target.value)}
              placeholder="Mandatory reason for reversing this payment..."
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:ring-2 focus:ring-indigo-500"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setReversingId(null)}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 rounded-md"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submittingReversal}
                className="px-3 py-1.5 text-xs font-medium text-white bg-rose-700 hover:bg-rose-800 rounded-md disabled:opacity-50"
              >
                {submittingReversal ? 'Submitting...' : 'Submit Reversal Request'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
