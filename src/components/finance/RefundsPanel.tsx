import { useCallback, useEffect, useMemo, useState } from 'react';
import { Banknote, CheckCircle2, RefreshCw, Search, XCircle } from 'lucide-react';
import type { AuthenticatedUser } from '../../../shared/schemas/auth.ts';
import { ApiClientError, apiRequest } from '../../lib/api.ts';
import { parseMoneyToMinor } from './financeCalculations.ts';
import {
  labelize,
  type FinancialAccountItem,
  type PaymentAllocationRecordDto,
  type PaymentListItemDto,
  type PaymentRefundDispositionDto,
  type RefundListItemDto,
  type StudentPickerRecord,
  type StudentWalletSummaryDto,
  type WalletTransactionItemDto,
} from './types.ts';

interface RefundsPanelProps {
  currentUser: AuthenticatedUser;
  today: string;
  money: (value: string | number) => string;
}

const STATUS_BADGE: Record<string, string> = {
  pending_approval: 'bg-amber-50 text-amber-800 border-amber-200',
  approved: 'bg-indigo-50 text-indigo-700 border-indigo-200',
  paid: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  rejected: 'bg-rose-50 text-rose-800 border-rose-200',
  cancelled: 'bg-slate-100 text-slate-600 border-slate-300',
};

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
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [accounts, setAccounts] = useState<FinancialAccountItem[]>([]);

  // Picker data for refund request form
  const [studentQuery, setStudentQuery] = useState('');
  const [studentHits, setStudentHits] = useState<StudentPickerRecord[]>([]);
  const [studentId, setStudentId] = useState('');
  const [studentPayments, setStudentPayments] = useState<PaymentListItemDto[]>([]);
  const [paymentAllocations, setPaymentAllocations] = useState<PaymentAllocationRecordDto[]>([]);
  const [walletSummary, setWalletSummary] = useState<StudentWalletSummaryDto | null>(null);
  const [walletCredits, setWalletCredits] = useState<WalletTransactionItemDto[]>([]);
  const [pickerLoading, setPickerLoading] = useState(false);

  // Request form fields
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

  const eligibleAllocations = useMemo(
    () =>
      paymentAllocations.filter((a) => {
        if (a.status !== 'active' || !a.journalEntryNumber) return false;
        const distinctInvoices = new Set(a.items.map((it) => it.invoiceId));
        return distinctInvoices.size === 1;
      }),
    [paymentAllocations],
  );

  const selectedAllocation = useMemo(
    () => paymentAllocations.find((a) => a.id === sourceReferenceId) ?? null,
    [paymentAllocations, sourceReferenceId],
  );

  const selectedWalletCredit = useMemo(
    () => walletCredits.find((tx) => tx.id === sourceReferenceId) ?? null,
    [walletCredits, sourceReferenceId],
  );

  const amountValidationMessage = useMemo(() => {
    if (!amount.trim()) return null;
    const minor = parseMoneyToMinor(amount);
    if (minor === null || minor <= 0n) return 'Enter a valid positive refund amount.';
    if (sourceType === 'unallocated_payment' && disposition) {
      const maxMinor = parseMoneyToMinor(disposition.remainingRefundableAmount);
      if (maxMinor !== null && minor > maxMinor) {
        return `Amount exceeds server-calculated remaining refundable balance (${money(disposition.remainingRefundableAmount)}).`;
      }
    }
    if (sourceType === 'payment_allocation' && selectedAllocation) {
      const maxMinor = parseMoneyToMinor(selectedAllocation.totalAllocatedAmount);
      if (maxMinor !== null && minor > maxMinor) {
        return `Amount exceeds selected allocation total (${money(selectedAllocation.totalAllocatedAmount)}).`;
      }
    }
    if (sourceType === 'wallet_credit') {
      const walletMinor = parseMoneyToMinor(walletSummary?.currentBalance ?? '0.00');
      const txMinor = selectedWalletCredit ? parseMoneyToMinor(selectedWalletCredit.amount) : null;
      if (walletMinor !== null && minor > walletMinor) {
        return `Amount exceeds available wallet balance (${money(walletSummary?.currentBalance ?? '0.00')}).`;
      }
      if (txMinor !== null && minor > txMinor) {
        return `Amount exceeds selected credit transaction (${money(selectedWalletCredit!.amount)}).`;
      }
    }
    return null;
  }, [amount, sourceType, disposition, selectedAllocation, walletSummary, selectedWalletCredit, money]);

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

  const searchStudents = useCallback(async (q: string) => {
    try {
      const qs = new URLSearchParams({ pageSize: '15' });
      if (q.trim()) qs.set('search', q.trim());
      const res = await apiRequest<{ items?: StudentPickerRecord[] }>(
        `/api/students?${qs.toString()}`,
      );
      setStudentHits(res.items ?? []);
    } catch {
      setStudentHits([]);
    }
  }, []);

  useEffect(() => {
    void loadRefunds();
    if (canRequest) {
      void searchStudents('');
    }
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
  }, [loadRefunds, canRequest, canExecute, searchStudents]);

  // Load payments and wallet info whenever student changes
  useEffect(() => {
    if (!canRequest || !studentId) {
      setStudentPayments([]);
      setWalletSummary(null);
      setWalletCredits([]);
      setPaymentId('');
      setPaymentAllocations([]);
      setDisposition(null);
      setSourceReferenceId('');
      return;
    }

    let cancelled = false;
    setPickerLoading(true);
    setPaymentId('');
    setPaymentAllocations([]);
    setDisposition(null);
    setSourceReferenceId('');

    void Promise.all([
      apiRequest<{ items: PaymentListItemDto[] }>(
        `/api/finance/payments?studentId=${encodeURIComponent(studentId)}&pageSize=50`,
      ).catch(() => ({ items: [] as PaymentListItemDto[] })),
      apiRequest<StudentWalletSummaryDto>(
        `/api/finance/students/${encodeURIComponent(studentId)}/wallet`,
      ).catch(() => null),
      apiRequest<{ items: WalletTransactionItemDto[] }>(
        `/api/finance/students/${encodeURIComponent(studentId)}/wallet/transactions?pageSize=50`,
      ).catch(() => ({ items: [] as WalletTransactionItemDto[] })),
    ])
      .then(([payRes, walRes, txRes]) => {
        if (cancelled) return;
        setStudentPayments(
          payRes.items.filter(
            (p) => p.status !== 'reversed' && p.accountingStatus === 'gl_posted',
          ),
        );
        setWalletSummary(walRes);
        setWalletCredits(
          txRes.items.filter(
            (tx) => tx.direction === 'credit' && tx.transactionType !== 'reversal' && !tx.isReversed,
          ),
        );
      })
      .finally(() => {
        if (!cancelled) setPickerLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [canRequest, studentId]);

  // Load payment disposition & allocations whenever selected payment changes
  useEffect(() => {
    if (!canRequest || sourceType === 'wallet_credit' || !paymentId) {
      setDisposition(null);
      setPaymentAllocations([]);
      return;
    }

    let cancelled = false;
    void Promise.all([
      apiRequest<PaymentRefundDispositionDto>(
        `/api/finance/payments/${encodeURIComponent(paymentId)}/refund-disposition`,
      ).catch(() => null),
      apiRequest<{ items: PaymentAllocationRecordDto[] }>(
        `/api/finance/payments/${encodeURIComponent(paymentId)}/allocations`,
      ).catch(() => ({ items: [] as PaymentAllocationRecordDto[] })),
    ]).then(([dispRes, allocRes]) => {
      if (cancelled) return;
      setDisposition(dispRes);
      setPaymentAllocations(allocRes.items);
      if (sourceType === 'unallocated_payment') {
        setSourceReferenceId(paymentId);
      } else {
        setSourceReferenceId('');
      }
    });

    return () => {
      cancelled = true;
    };
  }, [canRequest, paymentId, sourceType]);

  function handleSourceTypeChange(
    next: 'unallocated_payment' | 'payment_allocation' | 'wallet_credit',
  ) {
    setSourceType(next);
    setAmount('');
    if (next === 'unallocated_payment') {
      setSourceReferenceId(paymentId || '');
    } else {
      setSourceReferenceId('');
      if (next === 'wallet_credit') {
        setPaymentId('');
        setDisposition(null);
        setPaymentAllocations([]);
      }
    }
  }

  async function handleCreateRefund(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    setError(null);
    setNotice(null);
    if (!studentId || !sourceReferenceId) {
      setError('Select a student and a valid refund source before submitting.');
      return;
    }
    if (amountValidationMessage) {
      setError(amountValidationMessage);
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiRequest<{ refundNumber: string }>('/api/finance/refunds', {
        method: 'POST',
        body: JSON.stringify({
          studentId,
          paymentId: sourceType === 'wallet_credit' ? null : paymentId || null,
          sourceType,
          sourceReferenceId,
          amount,
          reason: reason.trim(),
          idempotencyKey: `rfd-${Date.now()}-${studentId.slice(0, 8)}`,
        }),
      });
      setNotice(`Refund request ${res.refundNumber} submitted for independent approval.`);
      setAmount('');
      setReason('');
      await loadRefunds();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to submit refund request.');
    } finally {
      setSubmitting(false);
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
          <h2 className="text-lg font-semibold text-slate-900">
            {isFamily ? 'My Refunds' : 'Refund Management'}
          </h2>
          <p className="text-xs text-slate-600">
            {isFamily
              ? 'View refund request status and payout history for your linked student records.'
              : 'Two-step control: independent approval reserves funds in Refunds Payable (2300); separate payout execution posts the Cash/Bank/MFS outflow.'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            aria-label="Filter refunds by status"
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
          className="bg-white border border-slate-200 rounded-lg p-4 space-y-4"
        >
          <div>
            <h3 className="text-sm font-semibold text-slate-900">Submit Refund Request</h3>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Select the student and verified GL-posted source. Final refundable balances are re-checked and locked on the server.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                1. Search student
              </label>
              <div className="flex gap-1.5">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={studentQuery}
                    onChange={(e) => setStudentQuery(e.target.value)}
                    placeholder="Name or student code"
                    className="w-full pl-8 pr-3 py-1.5 text-sm border border-slate-300 rounded-md"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => void searchStudents(studentQuery)}
                  className="px-2.5 py-1.5 text-xs font-medium text-white bg-indigo-600 rounded-md hover:bg-indigo-700"
                >
                  Search
                </button>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                2. Select student *
              </label>
              <select
                required
                value={studentId}
                onChange={(e) => setStudentId(e.target.value)}
                className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md bg-white"
              >
                <option value="">Choose student...</option>
                {studentHits.map((st) => (
                  <option key={st.id} value={st.id}>
                    {st.fullName} ({st.studentCode})
                    {st.className ? ` · ${st.className}` : ''}
                    {st.sectionName ? ` (${st.sectionName})` : ''}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                3. Refund source type *
              </label>
              <select
                value={sourceType}
                onChange={(e) =>
                  handleSourceTypeChange(
                    e.target.value as 'unallocated_payment' | 'payment_allocation' | 'wallet_credit',
                  )
                }
                className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md bg-white"
              >
                <option value="unallocated_payment">Unallocated Payment</option>
                <option value="payment_allocation">Payment Allocation (Single-Invoice)</option>
                <option value="wallet_credit">Wallet Credit Balance</option>
              </select>
            </div>
          </div>

          {studentId && pickerLoading && (
            <p className="text-xs text-slate-500">Loading eligible GL-posted payments and wallet credits...</p>
          )}

          {studentId && !pickerLoading && sourceType !== 'wallet_credit' && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  4. Select GL-posted payment *
                </label>
                <select
                  required
                  value={paymentId}
                  onChange={(e) => setPaymentId(e.target.value)}
                  className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md bg-white"
                >
                  <option value="">Choose payment...</option>
                  {studentPayments.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.receiptNumber} · {p.paymentDate} · {money(p.amount)} (Unalloc:{' '}
                      {money(p.unallocatedAmount)})
                    </option>
                  ))}
                </select>
                {studentPayments.length === 0 && (
                  <p className="text-[11px] text-amber-700 mt-1">
                    No eligible GL-posted payments found for this student.
                  </p>
                )}
              </div>

              {sourceType === 'payment_allocation' ? (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    5. Select single-invoice allocation *
                  </label>
                  <select
                    required
                    value={sourceReferenceId}
                    onChange={(e) => setSourceReferenceId(e.target.value)}
                    disabled={!paymentId}
                    className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md bg-white disabled:bg-slate-50"
                  >
                    <option value="">Choose active allocation...</option>
                    {eligibleAllocations.map((a) => {
                      const invNum = a.items[0]?.invoiceNumber ?? 'Invoice';
                      return (
                        <option key={a.id} value={a.id}>
                          {a.allocationDate} · {invNum} · {money(a.totalAllocatedAmount)} (
                          {a.journalEntryNumber})
                        </option>
                      );
                    })}
                  </select>
                  {paymentId && eligibleAllocations.length === 0 && (
                    <p className="text-[11px] text-amber-700 mt-1">
                      No active GL-posted single-invoice allocations found on this payment.
                    </p>
                  )}
                </div>
              ) : (
                <div className="flex flex-col justify-end">
                  <div className="px-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-md text-slate-600">
                    Source Reference:{' '}
                    <span className="font-mono text-slate-900">
                      {sourceReferenceId ? `Payment ${sourceReferenceId.slice(0, 8)}…` : 'Auto-linked when payment selected'}
                    </span>
                  </div>
                </div>
              )}
            </div>
          )}

          {studentId && !pickerLoading && sourceType === 'wallet_credit' && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="bg-slate-50 border border-slate-200 rounded-md p-3 text-xs space-y-1">
                <div className="flex justify-between">
                  <span className="text-slate-600">Derived Wallet Balance</span>
                  <span className="font-mono font-bold tabular-nums text-indigo-700">
                    {money(walletSummary?.currentBalance ?? '0.00')}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">Wallet Status</span>
                  <span className="font-medium text-slate-900">
                    {walletSummary?.wallet ? labelize(walletSummary.wallet.status) : 'Not created'}
                  </span>
                </div>
                {walletSummary?.wallet?.status === 'frozen' && (
                  <p className="text-amber-700 font-medium pt-0.5">
                    Wallet is frozen — unfreeze before refunding.
                  </p>
                )}
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  4. Select wallet credit source transaction *
                </label>
                <select
                  required
                  value={sourceReferenceId}
                  onChange={(e) => setSourceReferenceId(e.target.value)}
                  className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md bg-white"
                >
                  <option value="">Choose credit transaction...</option>
                  {walletCredits.map((tx) => (
                    <option key={tx.id} value={tx.id}>
                      {new Date(tx.createdAt).toLocaleDateString()} · {labelize(tx.transactionType)}{' '}
                      · +{money(tx.amount)}
                    </option>
                  ))}
                </select>
                {walletCredits.length === 0 && (
                  <p className="text-[11px] text-amber-700 mt-1">
                    No active wallet credit transactions found for this student.
                  </p>
                )}
              </div>
            </div>
          )}

          {disposition && sourceType !== 'wallet_credit' && (
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs bg-slate-50 border border-slate-200 rounded p-2.5">
              <span>
                Paid: <strong className="font-mono">{money(disposition.paymentAmount)}</strong>
              </span>
              <span>
                Allocated:{' '}
                <strong className="font-mono">{money(disposition.allocatedAmount)}</strong>
              </span>
              <span>
                Unallocated:{' '}
                <strong className="font-mono">{money(disposition.unallocatedAmount)}</strong>
              </span>
              <span>
                Prior Refunds:{' '}
                <strong className="font-mono">
                  {money(disposition.previousPaidRefunds)}
                </strong>
              </span>
              <span>
                Remaining Refundable:{' '}
                <strong className="font-mono text-indigo-700">
                  {money(disposition.remainingRefundableAmount)}
                </strong>
              </span>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Refund amount *
              </label>
              <input
                required
                type="number"
                step="0.01"
                min="0.01"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="0.00"
                className="w-full px-3 py-1.5 text-sm font-mono border border-slate-300 rounded-md"
              />
            </div>
            <div className="md:col-span-2">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Mandatory refund reason *
              </label>
              <input
                required
                minLength={3}
                type="text"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Document reason for refund approval & audit trail"
                className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md"
              />
            </div>
          </div>

          {amountValidationMessage && (
            <p className="text-xs font-medium text-rose-700">{amountValidationMessage}</p>
          )}

          <div className="flex items-center gap-3">
            <button
              type="submit"
              disabled={
                submitting ||
                !studentId ||
                !sourceReferenceId ||
                Boolean(amountValidationMessage) ||
                (sourceType === 'wallet_credit' && walletSummary?.wallet?.status === 'frozen')
              }
              className="px-3.5 py-1.5 text-xs font-medium text-white bg-indigo-600 rounded-md hover:bg-indigo-700 disabled:opacity-40"
            >
              {submitting ? 'Submitting...' : 'Submit Refund Request'}
            </button>
          </div>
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
                  <th className="px-4 py-2 font-medium">Source & Reason</th>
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
                        <span className="block text-[10px] text-slate-400 truncate max-w-[200px]">
                          {r.refundReason}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono font-semibold tabular-nums text-slate-900">
                        {money(r.refundAmount)}
                      </td>
                      <td className="px-4 py-2.5">
                        <span
                          className={`inline-block px-1.5 py-0.5 text-[10px] font-medium uppercase rounded border ${
                            STATUS_BADGE[r.refundStatus] ??
                            'bg-slate-100 text-slate-700 border-slate-300'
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
                            <span className="text-[11px] text-slate-400 italic">
                              Awaiting 2nd user
                            </span>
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
                  {acc.code} — {acc.name}
                  {acc.accountNumberMasked ? ` (${acc.accountNumberMasked})` : ''} · Bal:{' '}
                  {money(acc.currentBalance)}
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
