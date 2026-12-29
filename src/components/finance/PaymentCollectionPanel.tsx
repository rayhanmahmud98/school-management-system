import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CreditCard,
  FileText,
  Landmark,
  RefreshCw,
  Search,
  Wallet,
} from 'lucide-react';
import type { AuthenticatedUser } from '../../../shared/schemas/auth.ts';
import { PAYMENT_METHODS, type PaymentMethod } from '../../../shared/schemas/finance.ts';
import { ApiClientError, apiRequest } from '../../lib/api.ts';
import {
  computeCollectionPreview,
  formatMinorToDecimal,
  parseMoneyToMinor,
} from './financeCalculations.ts';
import {
  labelize,
  type CollectPaymentResultDto,
  type FinancialAccountItem,
  type OutstandingInvoiceDto,
  type StudentPickerRecord,
} from './types.ts';

interface PaymentCollectionPanelProps {
  currentUser: AuthenticatedUser;
  today: string;
  money: (value: string | number) => string;
  onOpenReceipts: (paymentId: string) => void;
  onOpenPaymentsHistory: () => void;
}

interface InvoiceSelectionState {
  selected: boolean;
  amount: string;
  expanded: boolean;
  itemAmounts: Record<string, string>;
}

function makeDraftIdempotencyKey(studentId: string): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `pay-${studentId.slice(0, 8)}-${Date.now()}-${rand}`;
}

export function PaymentCollectionPanel({
  currentUser,
  today,
  money,
  onOpenReceipts,
  onOpenPaymentsHistory,
}: PaymentCollectionPanelProps) {
  const canRecord =
    currentUser.role === 'admin' || currentUser.permissions.includes('finance.payments.record');
  const canReadAccounts =
    currentUser.role === 'admin' || currentUser.permissions.includes('finance.accounts.read');

  const [studentQuery, setStudentQuery] = useState('');
  const [studentHits, setStudentHits] = useState<StudentPickerRecord[]>([]);
  const [searchingStudents, setSearchingStudents] = useState(false);
  const [selectedStudent, setSelectedStudent] = useState<StudentPickerRecord | null>(null);

  const [invoices, setInvoices] = useState<OutstandingInvoiceDto[]>([]);
  const [loadingInvoices, setLoadingInvoices] = useState(false);
  const [totalOutstanding, setTotalOutstanding] = useState('0.00');
  const [walletBalance, setWalletBalance] = useState<string | null>(null);

  const [accounts, setAccounts] = useState<FinancialAccountItem[]>([]);
  const [loadingAccounts, setLoadingAccounts] = useState(false);
  const [accountsError, setAccountsError] = useState<string | null>(null);

  const [selections, setSelections] = useState<Record<string, InvoiceSelectionState>>({});

  // Payment fields
  const [paymentAmount, setPaymentAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('cash');
  const [financialAccountId, setFinancialAccountId] = useState('');
  const [referenceNumber, setReferenceNumber] = useState('');
  const [paymentDate, setPaymentDate] = useState(today);
  const [payerName, setPayerName] = useState('');
  const [payerRelation, setPayerRelation] = useState('');
  const [notes, setNotes] = useState('');
  const [creditExcessToWallet, setCreditExcessToWallet] = useState(false);
  const [draftIdempotencyKey, setDraftIdempotencyKey] = useState('');

  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmedResult, setConfirmedResult] = useState<CollectPaymentResultDto | null>(null);

  const searchStudents = useCallback(async (q: string) => {
    setSearchingStudents(true);
    try {
      const qs = new URLSearchParams({ pageSize: '15' });
      if (q.trim()) qs.set('search', q.trim());
      const res = await apiRequest<{ items?: StudentPickerRecord[] }>(
        `/api/students?${qs.toString()}`,
      );
      setStudentHits(res.items ?? []);
    } catch {
      setStudentHits([]);
    } finally {
      setSearchingStudents(false);
    }
  }, []);

  const loadAccounts = useCallback(async () => {
    if (!canReadAccounts) {
      setAccounts([]);
      setAccountsError('Your account lacks finance.accounts.read to load active cash/bank/MFS accounts.');
      return;
    }
    setLoadingAccounts(true);
    setAccountsError(null);
    try {
      const res = await apiRequest<{ items?: FinancialAccountItem[] }>('/api/finance/accounts');
      const active = (res.items ?? []).filter((a) => a.status === 'active');
      setAccounts(active);
      setFinancialAccountId((prev) =>
        prev && active.some((a) => a.id === prev) ? prev : (active[0]?.id ?? ''),
      );
    } catch (err) {
      setAccounts([]);
      setAccountsError(
        err instanceof ApiClientError ? err.message : 'Unable to load active financial accounts.',
      );
    } finally {
      setLoadingAccounts(false);
    }
  }, [canReadAccounts]);

  useEffect(() => {
    void searchStudents('');
    void loadAccounts();
  }, [searchStudents, loadAccounts]);

  const loadStudentFinanceContext = useCallback(async (studentId: string) => {
    setLoadingInvoices(true);
    setError(null);
    try {
      const [invRes, walletRes] = await Promise.all([
        apiRequest<{
          studentId: string;
          totalOutstandingAmount: string;
          invoiceCount: number;
          invoices: OutstandingInvoiceDto[];
        }>(`/api/finance/students/${studentId}/outstanding-invoices`),
        apiRequest<{ currentBalance: string }>(`/api/finance/students/${studentId}/wallet`).catch(
          () => null,
        ),
      ]);
      setInvoices(invRes.invoices ?? []);
      setTotalOutstanding(invRes.totalOutstandingAmount ?? '0.00');
      setWalletBalance(walletRes?.currentBalance ?? null);
      setSelections({});
      setDraftIdempotencyKey(makeDraftIdempotencyKey(studentId));
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : 'Unable to load student outstanding invoices.',
      );
      setInvoices([]);
      setTotalOutstanding('0.00');
      setWalletBalance(null);
    } finally {
      setLoadingInvoices(false);
    }
  }, []);

  function handleSelectStudent(st: StudentPickerRecord) {
    setSelectedStudent(st);
    setConfirmedResult(null);
    setPaymentAmount('');
    setReferenceNumber('');
    setNotes('');
    setPayerName('');
    setPayerRelation('');
    setCreditExcessToWallet(false);
    void loadStudentFinanceContext(st.id);
  }

  function toggleInvoice(inv: OutstandingInvoiceDto) {
    if (!inv.isGlRecognized) return;
    setSelections((prev) => {
      const cur = prev[inv.id];
      if (cur?.selected) {
        const next = { ...prev };
        delete next[inv.id];
        return next;
      }
      return {
        ...prev,
        [inv.id]: {
          selected: true,
          amount: inv.balanceAmount,
          expanded: false,
          itemAmounts: {},
        },
      };
    });
  }

  function updateInvoiceAmount(invId: string, amount: string) {
    setSelections((prev) => {
      const cur = prev[invId];
      if (!cur) return prev;
      return { ...prev, [invId]: { ...cur, amount } };
    });
  }

  function toggleExpandInvoice(invId: string) {
    setSelections((prev) => {
      const cur = prev[invId];
      if (!cur) return prev;
      return { ...prev, [invId]: { ...cur, expanded: !cur.expanded } };
    });
  }

  function updateItemAmount(inv: OutstandingInvoiceDto, itemId: string, value: string) {
    setSelections((prev) => {
      const cur = prev[inv.id];
      if (!cur) return prev;
      const nextItems = { ...cur.itemAmounts, [itemId]: value };
      let sumMinor = 0n;
      let anyEntered = false;
      for (const item of inv.items) {
        const raw = nextItems[item.id];
        if (raw !== undefined && raw.trim() !== '') {
          const parsed = parseMoneyToMinor(raw);
          if (parsed !== null && parsed >= 0n) {
            sumMinor += parsed;
            anyEntered = true;
          }
        }
      }
      return {
        ...prev,
        [inv.id]: {
          ...cur,
          itemAmounts: nextItems,
          amount: anyEntered ? formatMinorToDecimal(sumMinor) : cur.amount,
        },
      };
    });
  }

  function fillPaymentFromSelected() {
    let totalMinor = 0n;
    for (const inv of invoices) {
      const sel = selections[inv.id];
      if (!sel?.selected) continue;
      const m = parseMoneyToMinor(sel.amount);
      if (m !== null && m > 0n) totalMinor += m;
    }
    if (totalMinor > 0n) {
      setPaymentAmount(formatMinorToDecimal(totalMinor));
    }
  }

  const selectedInvoiceList = useMemo(
    () => invoices.filter((inv) => selections[inv.id]?.selected),
    [invoices, selections],
  );

  const preview = useMemo(
    () =>
      computeCollectionPreview({
        paymentAmount,
        creditExcessToWallet,
        invoiceAllocations: selectedInvoiceList.map((inv) => {
          const sel = selections[inv.id]!;
          const enteredItems = inv.items
            .map((it) => ({
              invoiceItemId: it.id,
              amount: sel.itemAmounts[it.id] ?? '',
              remainingItemAmount: it.remainingItemAmount,
            }))
            .filter((x) => x.amount.trim() !== '' && x.amount.trim() !== '0' && x.amount.trim() !== '0.00');
          return {
            invoiceId: inv.id,
            amount: sel.amount,
            invoiceBalanceAmount: inv.balanceAmount,
            itemAmounts: enteredItems,
          };
        }),
      }),
    [paymentAmount, creditExcessToWallet, selectedInvoiceList, selections],
  );

  const selectedAccount = useMemo(
    () => accounts.find((a) => a.id === financialAccountId) ?? null,
    [accounts, financialAccountId],
  );

  const groupedAccounts = useMemo(() => {
    const groups: Record<'cash' | 'bank' | 'mfs', FinancialAccountItem[]> = {
      cash: [],
      bank: [],
      mfs: [],
    };
    for (const acc of accounts) {
      groups[acc.accountType].push(acc);
    }
    return groups;
  }, [accounts]);

  function openConfirmation(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!selectedStudent) {
      setError('Select a student before collecting a payment.');
      return;
    }
    if (!financialAccountId || !selectedAccount) {
      setError('Select an active Cash, Bank, or MFS financial account.');
      return;
    }
    const payMinor = parseMoneyToMinor(paymentAmount);
    if (payMinor === null || payMinor <= 0n) {
      setError('Enter a payment amount greater than zero.');
      return;
    }
    if (preview.validationMessage) {
      setError(preview.validationMessage);
      return;
    }
    if (
      (paymentMethod === 'bank_transfer' || paymentMethod === 'mobile_money' || paymentMethod === 'cheque') &&
      !referenceNumber.trim()
    ) {
      // Optional in schema, but warn softly by allowing confirm modal while surfacing field.
    }
    setConfirmOpen(true);
  }

  async function handleConfirmCollection() {
    if (!selectedStudent || !selectedAccount || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const allocPayload = selectedInvoiceList.map((inv) => {
        const sel = selections[inv.id]!;
        const items = inv.items
          .map((it) => {
            const raw = sel.itemAmounts[it.id]?.trim() ?? '';
            const m = parseMoneyToMinor(raw);
            if (m === null || m <= 0n) return null;
            return { invoiceItemId: it.id, amount: formatMinorToDecimal(m) };
          })
          .filter((x): x is { invoiceItemId: string; amount: string } => x !== null);
        return {
          invoiceId: inv.id,
          amount: formatMinorToDecimal(parseMoneyToMinor(sel.amount) ?? 0n),
          ...(items.length > 0 ? { items } : {}),
        };
      });

      const idemKey = draftIdempotencyKey || makeDraftIdempotencyKey(selectedStudent.id);
      const res = await apiRequest<CollectPaymentResultDto>('/api/finance/payments/collect', {
        method: 'POST',
        body: JSON.stringify({
          studentId: selectedStudent.id,
          financialAccountId: selectedAccount.id,
          amount: formatMinorToDecimal(parseMoneyToMinor(paymentAmount) ?? 0n),
          paymentMethod,
          referenceNumber: referenceNumber.trim() || null,
          paymentDate,
          payerName: payerName.trim() || null,
          payerRelation: payerRelation.trim() || null,
          notes: notes.trim() || null,
          idempotencyKey: idemKey,
          allocations: allocPayload,
          creditExcessToWallet,
        }),
      });

      setConfirmOpen(false);
      setConfirmedResult(res);
      setPaymentAmount('');
      setReferenceNumber('');
      setNotes('');
      await Promise.all([loadStudentFinanceContext(selectedStudent.id), loadAccounts()]);
    } catch (err) {
      setConfirmOpen(false);
      setError(
        err instanceof ApiClientError
          ? err.message
          : 'Unable to confirm payment. Verify details and try again.',
      );
    } finally {
      setSubmitting(false);
    }
  }

  if (!canRecord) {
    return (
      <div className="p-6 bg-white border border-slate-200 rounded-lg text-sm text-slate-600">
        You do not have permission (<span className="font-mono">finance.payments.record</span>) to
        collect payments.
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Collect Student Payment</h2>
          <p className="text-xs text-slate-600 mt-0.5">
            GL-integrated multi-invoice &amp; category allocation with active financial account
            selection, optional excess wallet credit, and atomic dual receipt issuance.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            void loadAccounts();
            if (selectedStudent) void loadStudentFinanceContext(selectedStudent.id);
          }}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
        >
          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
          Refresh
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="p-3 text-sm text-rose-800 bg-rose-50 border border-rose-200 rounded-md flex items-start gap-2"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {/* Post-Confirmation Success Card */}
      {confirmedResult && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" aria-hidden="true" />
              <div>
                <h3 className="text-sm font-semibold text-emerald-900">
                  Payment Confirmed — {confirmedResult.receiptNumber}
                </h3>
                <p className="text-xs text-emerald-800 mt-0.5">
                  Status: <strong>{labelize(confirmedResult.status)}</strong> · Accounting:{' '}
                  <strong>{labelize(confirmedResult.accountingStatus)}</strong>
                  {confirmedResult.journalEntryNumber
                    ? ` · Journal: ${confirmedResult.journalEntryNumber}`
                    : ''}
                  {confirmedResult.alreadyExisted ? ' (Idempotent replay — no duplicate created)' : ''}
                </p>
              </div>
            </div>
            <div className="text-right">
              <p className="text-xs text-emerald-700">Confirmed Amount</p>
              <p className="text-lg font-mono font-bold tabular-nums text-emerald-900">
                {money(confirmedResult.amount)}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs bg-white/80 border border-emerald-200 rounded-md p-3">
            <div>
              <span className="text-slate-500 block">Unallocated</span>
              <span className="font-mono font-semibold text-slate-900 tabular-nums">
                {money(confirmedResult.unallocatedAmount)}
              </span>
            </div>
            <div>
              <span className="text-slate-500 block">Credited to Wallet</span>
              <span className="font-mono font-semibold text-indigo-700 tabular-nums">
                {money(confirmedResult.creditedToWalletAmount)}
              </span>
            </div>
            <div className="col-span-2">
              <span className="text-slate-500 block">Dual Receipts Issued</span>
              <span className="font-mono font-medium text-slate-900">
                {confirmedResult.receipts && confirmedResult.receipts.length > 0
                  ? confirmedResult.receipts.map((r) => r.receiptNumber).join(' · ')
                  : confirmedResult.receiptNumber}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => onOpenReceipts(confirmedResult.paymentId)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-indigo-600 rounded-md hover:bg-indigo-700"
            >
              <FileText className="w-3.5 h-3.5" aria-hidden="true" />
              Open Both Receipts (Student &amp; Office Copies)
            </button>
            <button
              type="button"
              onClick={onOpenPaymentsHistory}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
            >
              View Payment History
            </button>
            <button
              type="button"
              onClick={() => setConfirmedResult(null)}
              className="px-3 py-1.5 text-xs font-medium text-emerald-800 hover:underline"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Step 1: Student Selection */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-slate-900">1. Select Student</h3>
          <span className="text-[11px] text-slate-500">
            One student per payment (cross-student invoice mixing is blocked).
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <label htmlFor="collect-student-search" className="block text-xs font-medium text-slate-700 mb-1">
              Search by name, student code, or admission #
            </label>
            <div className="flex gap-2">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
                <input
                  id="collect-student-search"
                  type="text"
                  value={studentQuery}
                  onChange={(e) => setStudentQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void searchStudents(studentQuery);
                    }
                  }}
                  placeholder="Type name or student code..."
                  className="w-full pl-8 pr-3 py-1.5 text-sm border border-slate-300 rounded-md focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500"
                />
              </div>
              <button
                type="button"
                disabled={searchingStudents}
                onClick={() => void searchStudents(studentQuery)}
                className="px-3 py-1.5 text-xs font-medium text-white bg-indigo-600 rounded-md hover:bg-indigo-700 disabled:opacity-50"
              >
                {searchingStudents ? '...' : 'Search'}
              </button>
            </div>
          </div>

          <div>
            <label htmlFor="collect-student-select" className="block text-xs font-medium text-slate-700 mb-1">
              Student
            </label>
            <select
              id="collect-student-select"
              value={selectedStudent?.id ?? ''}
              onChange={(e) => {
                const hit = studentHits.find((s) => s.id === e.target.value);
                if (hit) handleSelectStudent(hit);
              }}
              className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md bg-white focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500"
            >
              <option value="">Choose a student...</option>
              {studentHits.map((st) => (
                <option key={st.id} value={st.id}>
                  {st.fullName} ({st.studentCode})
                  {st.className ? ` — ${st.className}${st.sectionName ? ` (${st.sectionName})` : ''}` : ''}
                </option>
              ))}
            </select>
          </div>
        </div>

        {selectedStudent && (
          <div className="bg-slate-50 border border-slate-200 rounded-md p-3 flex flex-wrap items-center justify-between gap-4 text-xs">
            <div className="space-y-0.5">
              <p className="text-sm font-semibold text-slate-900">{selectedStudent.fullName}</p>
              <p className="text-slate-600">
                ID: <span className="font-mono font-medium">{selectedStudent.studentCode}</span>
                {selectedStudent.className ? ` · Class: ${selectedStudent.className}` : ''}
                {selectedStudent.sectionName ? ` · Section: ${selectedStudent.sectionName}` : ''}
                {selectedStudent.rollNumber ? ` · Roll: ${selectedStudent.rollNumber}` : ''}
              </p>
            </div>
            <div className="flex flex-wrap gap-5">
              <div className="text-right">
                <span className="text-slate-500 block">Outstanding Dues</span>
                <span className="font-mono text-sm font-semibold text-slate-900 tabular-nums">
                  {money(totalOutstanding)}
                </span>
              </div>
              {walletBalance !== null && (
                <div className="text-right">
                  <span className="text-slate-500 block flex items-center gap-1 justify-end">
                    <Wallet className="w-3 h-3 text-indigo-600" aria-hidden="true" />
                    Credit Wallet
                  </span>
                  <span className="font-mono text-sm font-semibold text-indigo-700 tabular-nums">
                    {money(walletBalance)}
                  </span>
                </div>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Step 2 & 3: Invoices + Allocation & Payment Details */}
      {selectedStudent && (
        <form onSubmit={openConfirmation} className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* Left: Multi-Invoice & Category Allocation */}
          <section className="xl:col-span-7 bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  2. Outstanding Invoices &amp; Category Allocations
                </h3>
                <p className="text-[11px] text-slate-500">
                  Select one or more GL-recognized invoices. Expand a row to enter optional
                  category/item-level amounts.
                </p>
              </div>
              <button
                type="button"
                onClick={fillPaymentFromSelected}
                disabled={selectedInvoiceList.length === 0}
                className="px-2.5 py-1 text-xs font-medium text-indigo-700 bg-indigo-50 border border-indigo-200 rounded hover:bg-indigo-100 disabled:opacity-40"
              >
                Use Selected Total
              </button>
            </div>

            {loadingInvoices ? (
              <div className="p-6 space-y-2">
                <div className="h-4 bg-slate-100 rounded animate-pulse w-3/4" />
                <div className="h-4 bg-slate-100 rounded animate-pulse w-1/2" />
                <div className="h-4 bg-slate-100 rounded animate-pulse w-2/3" />
              </div>
            ) : invoices.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                No outstanding invoices found for this student. You can still collect an advance /
                unallocated payment or credit excess directly to the student&apos;s credit wallet.
              </div>
            ) : (
              <div className="divide-y divide-slate-200">
                {invoices.map((inv) => {
                  const sel = selections[inv.id];
                  const isSelected = Boolean(sel?.selected);
                  const glReady = inv.isGlRecognized;
                  return (
                    <div
                      key={inv.id}
                      className={`p-4 space-y-3 ${isSelected ? 'bg-indigo-50/40' : ''} ${
                        !glReady ? 'bg-slate-50/70' : ''
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="flex items-start gap-3">
                          <input
                            type="checkbox"
                            aria-label={`Select invoice ${inv.invoiceNumber}`}
                            checked={isSelected}
                            disabled={!glReady}
                            onChange={() => toggleInvoice(inv)}
                            className="mt-1 h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 disabled:opacity-40"
                          />
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono text-xs font-semibold text-slate-900">
                                {inv.invoiceNumber}
                              </span>
                              <span className="text-[11px] text-slate-500">{inv.billingPeriod}</span>
                              <span
                                className={`text-[10px] font-medium uppercase px-1.5 py-0.5 rounded border ${
                                  inv.status === 'overdue'
                                    ? 'bg-rose-50 text-rose-700 border-rose-200'
                                    : inv.status === 'partial'
                                      ? 'bg-amber-50 text-amber-800 border-amber-200'
                                      : 'bg-slate-100 text-slate-700 border-slate-200'
                                }`}
                              >
                                {labelize(inv.status)}
                              </span>
                              {!glReady && (
                                <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200">
                                  Legacy non-GL
                                </span>
                              )}
                            </div>
                            <p className="text-[11px] text-slate-500 mt-0.5">
                              Issued {inv.issueDate} · Due {inv.dueDate} · Net{' '}
                              <span className="font-mono tabular-nums">{money(inv.netAmount)}</span>{' '}
                              · Paid{' '}
                              <span className="font-mono tabular-nums">{money(inv.paidAmount)}</span>
                            </p>
                          </div>
                        </div>

                        <div className="text-right">
                          <span className="text-[10px] uppercase tracking-wide text-slate-500 block">
                            Outstanding
                          </span>
                          <span className="font-mono text-xs font-bold tabular-nums text-slate-900">
                            {money(inv.balanceAmount)}
                          </span>
                        </div>
                      </div>

                      {!glReady && (
                        <p className="pl-7 text-[11px] text-amber-800">
                          Legacy unposted invoice — excluded from GL multi-invoice allocation until
                          cutover. Use the legacy single-invoice payment form under Invoices if
                          collecting against this historical invoice.
                        </p>
                      )}

                      {isSelected && sel && (
                        <div className="pl-7 space-y-2.5">
                          <div className="flex flex-wrap items-center gap-3">
                            <label className="text-xs font-medium text-slate-700">
                              Allocate amount:
                            </label>
                            <input
                              type="number"
                              step="0.01"
                              min="0.01"
                              max={inv.balanceAmount}
                              required
                              value={sel.amount}
                              onChange={(e) => updateInvoiceAmount(inv.id, e.target.value)}
                              className="w-36 px-2.5 py-1 text-xs font-mono border border-slate-300 rounded-md bg-white focus:ring-2 focus:ring-indigo-500"
                            />
                            <button
                              type="button"
                              onClick={() => updateInvoiceAmount(inv.id, inv.balanceAmount)}
                              className="text-[11px] font-medium text-indigo-700 hover:underline"
                            >
                              Full ({money(inv.balanceAmount)})
                            </button>
                            {inv.items.length > 0 && (
                              <button
                                type="button"
                                onClick={() => toggleExpandInvoice(inv.id)}
                                className="ml-auto inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 hover:text-slate-900"
                              >
                                {sel.expanded ? (
                                  <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                                ) : (
                                  <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                                )}
                                Category breakdown ({inv.items.length})
                              </button>
                            )}
                          </div>

                          {sel.expanded && inv.items.length > 0 && (
                            <div className="border border-slate-200 rounded-md bg-white overflow-x-auto">
                              <table className="w-full text-[11px] text-left">
                                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                                  <tr>
                                    <th className="px-3 py-1.5 font-medium">Category / Item</th>
                                    <th className="px-3 py-1.5 font-medium text-right">Remaining</th>
                                    <th className="px-3 py-1.5 font-medium text-right">Allocate</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100">
                                  {inv.items.map((item) => (
                                    <tr key={item.id}>
                                      <td className="px-3 py-1.5">
                                        <span className="font-medium text-slate-800">
                                          {item.categoryName ?? 'Uncategorized'}
                                        </span>
                                        <span className="block text-slate-500">
                                          {item.description}
                                        </span>
                                      </td>
                                      <td className="px-3 py-1.5 text-right font-mono tabular-nums text-slate-600">
                                        {money(item.remainingItemAmount)}
                                      </td>
                                      <td className="px-3 py-1.5 text-right">
                                        <input
                                          type="number"
                                          step="0.01"
                                          min="0"
                                          max={item.remainingItemAmount}
                                          value={sel.itemAmounts[item.id] ?? ''}
                                          onChange={(e) =>
                                            updateItemAmount(inv, item.id, e.target.value)
                                          }
                                          placeholder="Auto"
                                          className="w-24 px-2 py-1 text-right font-mono border border-slate-300 rounded focus:ring-2 focus:ring-indigo-500"
                                        />
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Right: Financial Account, Payment Details & Live Summary */}
          <section className="xl:col-span-5 space-y-4">
            <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
              <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                <Landmark className="w-4 h-4 text-indigo-600" aria-hidden="true" />
                3. Financial Account &amp; Payment Details
              </h3>

              {/* Active Financial Account Picker (Masked Only) */}
              <div>
                <label
                  htmlFor="collect-financial-account"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Receiving Account (Active Cash / Bank / MFS) *
                </label>
                {loadingAccounts ? (
                  <p className="text-xs text-slate-500">Loading active accounts...</p>
                ) : accountsError ? (
                  <p className="text-xs text-rose-700">{accountsError}</p>
                ) : accounts.length === 0 ? (
                  <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded p-2">
                    No active cash, bank, or MFS financial accounts exist yet. Create one under the
                    Accounts tab before confirming GL payments.
                  </p>
                ) : (
                  <select
                    id="collect-financial-account"
                    required
                    value={financialAccountId}
                    onChange={(e) => setFinancialAccountId(e.target.value)}
                    className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md bg-white focus:ring-2 focus:ring-indigo-500"
                  >
                    <option value="">Select active account...</option>
                    {(['cash', 'bank', 'mfs'] as const).map((type) =>
                      groupedAccounts[type].length > 0 ? (
                        <optgroup key={type} label={labelize(type) + ' Accounts'}>
                          {groupedAccounts[type].map((acc) => (
                            <option key={acc.id} value={acc.id}>
                              {acc.code} — {acc.name}
                              {acc.providerName ? ` (${acc.providerName})` : ''}
                              {acc.accountNumberMasked ? ` · ${acc.accountNumberMasked}` : ''}
                            </option>
                          ))}
                        </optgroup>
                      ) : null,
                    )}
                  </select>
                )}
                {selectedAccount && (
                  <p className="text-[11px] text-slate-500 mt-1">
                    Type: <strong>{labelize(selectedAccount.accountType)}</strong>
                    {selectedAccount.accountNumberMasked
                      ? ` · Masked #: ${selectedAccount.accountNumberMasked}`
                      : ''}
                    {selectedAccount.branchName ? ` · Branch: ${selectedAccount.branchName}` : ''}
                  </p>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="collect-amount"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Total Payment Amount *
                  </label>
                  <input
                    id="collect-amount"
                    type="number"
                    step="0.01"
                    min="0.01"
                    required
                    value={paymentAmount}
                    onChange={(e) => setPaymentAmount(e.target.value)}
                    placeholder="0.00"
                    className="w-full px-3 py-1.5 text-sm font-mono border border-slate-300 rounded-md focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
                <div>
                  <label
                    htmlFor="collect-method"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Payment Method *
                  </label>
                  <select
                    id="collect-method"
                    value={paymentMethod}
                    onChange={(e) => setPaymentMethod(e.target.value as PaymentMethod)}
                    className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md bg-white focus:ring-2 focus:ring-indigo-500"
                  >
                    {PAYMENT_METHODS.map((m) => (
                      <option key={m} value={m}>
                        {labelize(m)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="collect-date"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Payment Date *
                  </label>
                  <input
                    id="collect-date"
                    type="date"
                    required
                    value={paymentDate}
                    onChange={(e) => setPaymentDate(e.target.value)}
                    className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
                <div>
                  <label
                    htmlFor="collect-ref"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Transaction Reference
                  </label>
                  <input
                    id="collect-ref"
                    type="text"
                    maxLength={80}
                    value={referenceNumber}
                    onChange={(e) => setReferenceNumber(e.target.value)}
                    placeholder="Txn / Cheque / TrxID"
                    className="w-full px-3 py-1.5 text-sm font-mono border border-slate-300 rounded-md focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="collect-payer-name"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Payer Name
                  </label>
                  <input
                    id="collect-payer-name"
                    type="text"
                    maxLength={120}
                    value={payerName}
                    onChange={(e) => setPayerName(e.target.value)}
                    placeholder="Guardian or payer"
                    className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
                <div>
                  <label
                    htmlFor="collect-payer-rel"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Relationship
                  </label>
                  <input
                    id="collect-payer-rel"
                    type="text"
                    maxLength={60}
                    value={payerRelation}
                    onChange={(e) => setPayerRelation(e.target.value)}
                    placeholder="e.g. Father, Mother"
                    className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="collect-notes"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Notes (optional)
                </label>
                <textarea
                  id="collect-notes"
                  rows={2}
                  maxLength={400}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Optional receipt notes..."
                  className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              <label className="flex items-start gap-2 text-xs text-slate-700 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={creditExcessToWallet}
                  onChange={(e) => setCreditExcessToWallet(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                />
                <span>
                  Credit any excess payment amount to the student&apos;s credit wallet (DR 2100 /
                  CR 2200). Otherwise leave as unallocated receipt.
                </span>
              </label>
            </div>

            {/* Live Allocation Preview */}
            <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                  Live Allocation Summary (Preview)
                </h4>
                <span className="text-[10px] text-slate-400">Server authoritative</span>
              </div>
              <dl className="space-y-1.5 text-xs">
                <div className="flex justify-between">
                  <dt className="text-slate-600">Total Payment</dt>
                  <dd className="font-mono font-bold tabular-nums text-slate-900">
                    {money(preview.paymentAmount)}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate-600">
                    Allocated ({selectedInvoiceList.length} invoice
                    {selectedInvoiceList.length === 1 ? '' : 's'})
                  </dt>
                  <dd className="font-mono font-semibold tabular-nums text-emerald-700">
                    {money(preview.totalAllocated)}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate-600">Unallocated Remainder</dt>
                  <dd className="font-mono font-semibold tabular-nums text-slate-800">
                    {money(preview.unallocatedAmount)}
                  </dd>
                </div>
                <div className="flex justify-between pt-1.5 border-t border-slate-200">
                  <dt className="text-slate-700 font-medium">Wallet Credit Added</dt>
                  <dd className="font-mono font-semibold tabular-nums text-indigo-700">
                    {money(preview.walletCreditAmount)}
                  </dd>
                </div>
              </dl>

              {preview.validationMessage && (
                <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded px-2.5 py-2">
                  {preview.validationMessage}
                </p>
              )}

              <button
                type="submit"
                disabled={
                  submitting ||
                  !financialAccountId ||
                  accounts.length === 0 ||
                  Boolean(preview.validationMessage) ||
                  !paymentAmount
                }
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-white bg-indigo-600 hover:bg-indigo-700 rounded-md disabled:opacity-40"
              >
                <CreditCard className="w-4 h-4" aria-hidden="true" />
                Review &amp; Confirm Payment
              </button>
            </div>
          </section>
        </form>
      )}

      {/* Pre-Confirmation Summary Modal */}
      {confirmOpen && selectedStudent && selectedAccount && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-payment-title"
          className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
        >
          <div className="bg-white border border-slate-200 rounded-lg shadow-xl max-w-lg w-full p-6 space-y-4">
            <h3 id="confirm-payment-title" className="text-base font-semibold text-slate-900">
              Confirm Payment &amp; Dual Receipt Issuance
            </h3>
            <p className="text-xs text-slate-600">
              Confirming posts the GL journal entry, applies selected allocations, updates the
              receiving account balance, and atomically generates both Student/Guardian and
              Institutional/Office receipts.
            </p>

            <div className="bg-slate-50 border border-slate-200 rounded-md p-3 space-y-2 text-xs">
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">Student</span>
                <span className="font-semibold text-slate-900">
                  {selectedStudent.fullName} ({selectedStudent.studentCode})
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">Financial Account</span>
                <span className="font-medium text-slate-900">
                  {selectedAccount.code} — {selectedAccount.name}
                  {selectedAccount.accountNumberMasked
                    ? ` (${selectedAccount.accountNumberMasked})`
                    : ''}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">Method / Date</span>
                <span className="font-medium text-slate-900">
                  {labelize(paymentMethod)} · {paymentDate}
                </span>
              </div>
              {referenceNumber.trim() && (
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500">Reference #</span>
                  <span className="font-mono text-slate-900">{referenceNumber.trim()}</span>
                </div>
              )}
              <div className="pt-2 border-t border-slate-200 space-y-1">
                <div className="flex justify-between">
                  <span className="text-slate-600">Payment Amount</span>
                  <span className="font-mono font-bold tabular-nums text-slate-900">
                    {money(preview.paymentAmount)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">Allocated</span>
                  <span className="font-mono font-semibold tabular-nums text-emerald-700">
                    {money(preview.totalAllocated)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">Unallocated</span>
                  <span className="font-mono tabular-nums text-slate-800">
                    {money(preview.unallocatedAmount)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">Credited to Wallet</span>
                  <span className="font-mono tabular-nums text-indigo-700">
                    {money(preview.walletCreditAmount)}
                  </span>
                </div>
              </div>
            </div>

            {selectedInvoiceList.length > 0 && (
              <div className="max-h-36 overflow-y-auto border border-slate-200 rounded-md text-xs divide-y divide-slate-100">
                {selectedInvoiceList.map((inv) => (
                  <div key={inv.id} className="px-3 py-1.5 flex justify-between gap-2">
                    <span className="font-mono text-slate-700">
                      {inv.invoiceNumber} ({inv.billingPeriod})
                    </span>
                    <span className="font-mono font-semibold tabular-nums text-slate-900">
                      {money(selections[inv.id]?.amount ?? '0.00')}
                    </span>
                  </div>
                ))}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setConfirmOpen(false)}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
              >
                Back to Edit
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleConfirmCollection()}
                className="px-4 py-1.5 text-xs font-medium text-white bg-indigo-600 rounded-md hover:bg-indigo-700 disabled:opacity-50"
              >
                {submitting ? 'Confirming...' : 'Confirm & Issue Receipts'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
