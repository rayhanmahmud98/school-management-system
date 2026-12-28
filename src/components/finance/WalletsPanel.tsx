import { useCallback, useEffect, useState } from 'react';
import { Lock, RefreshCw, RotateCcw, Search, Unlock, Wallet } from 'lucide-react';
import type { AuthenticatedUser } from '../../../shared/schemas/auth.ts';
import { ApiClientError, apiRequest } from '../../lib/api.ts';
import {
  labelize,
  type LedgerAccountItem,
  type StudentWalletSummaryDto,
  type WalletTransactionItemDto,
} from './types.ts';

interface WalletsPanelProps {
  currentUser: AuthenticatedUser;
  today: string;
  money: (value: string | number) => string;
}

interface StudentSearchHit {
  id: string;
  studentCode: string;
  fullName: string;
}

interface OutstandingInvoiceOption {
  id: string;
  invoiceNumber: string;
  billingPeriod: string;
  balanceAmount: string;
  accountingStatus: string;
  status: string;
}

export function WalletsPanel({ currentUser, today, money }: WalletsPanelProps) {
  const isFamily = currentUser.role === 'student' || currentUser.role === 'parent';
  const canFreeze =
    !isFamily &&
    (currentUser.role === 'admin' ||
      currentUser.permissions.includes('wallet.freeze') ||
      currentUser.permissions.includes('finance.accounts.manage') ||
      currentUser.permissions.includes('finance.payments.refund'));
  const canApply =
    !isFamily &&
    (currentUser.role === 'admin' ||
      currentUser.permissions.includes('wallet.apply') ||
      currentUser.permissions.includes('finance.payments.record'));
  const canAdjustRequest =
    !isFamily &&
    (currentUser.role === 'admin' ||
      currentUser.permissions.includes('wallet.adjust.request') ||
      currentUser.permissions.includes('finance.approvals.request') ||
      currentUser.permissions.includes('finance.payments.record'));

  const [studentQuery, setStudentQuery] = useState('');
  const [studentHits, setStudentHits] = useState<StudentSearchHit[]>([]);
  const [selectedStudentId, setSelectedStudentId] = useState('');

  const [summary, setSummary] = useState<StudentWalletSummaryDto | null>(null);
  const [transactions, setTransactions] = useState<WalletTransactionItemDto[]>([]);
  const [invoices, setInvoices] = useState<OutstandingInvoiceOption[]>([]);
  const [ledgerAccounts, setLedgerAccounts] = useState<LedgerAccountItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Forms
  const [applyInvoiceId, setApplyInvoiceId] = useState('');
  const [applyAmount, setApplyAmount] = useState('');
  const [applyDate, setApplyDate] = useState(today);
  const [applyReason, setApplyReason] = useState('Applied credit wallet balance to fee invoice');

  const [adjDirection, setAdjDirection] = useState<'credit' | 'debit'>('credit');
  const [adjAmount, setAdjAmount] = useState('');
  const [adjCounterpartId, setAdjCounterpartId] = useState('');
  const [adjDate, setAdjDate] = useState(today);
  const [adjReason, setAdjReason] = useState('');

  const [freezeModal, setFreezeModal] = useState<'freeze' | 'unfreeze' | null>(null);
  const [freezeReason, setFreezeReason] = useState('');
  const [reversingTx, setReversingTx] = useState<WalletTransactionItemDto | null>(null);
  const [reversalReason, setReversalReason] = useState('');

  const searchStudents = useCallback(async (q: string) => {
    try {
      const qs = new URLSearchParams({ pageSize: '12' });
      if (q.trim()) qs.set('search', q.trim());
      const res = await apiRequest<{
        items?: StudentSearchHit[];
        students?: StudentSearchHit[];
      }>(`/api/students?${qs.toString()}`);
      setStudentHits(res.items ?? res.students ?? []);
    } catch {
      setStudentHits([]);
    }
  }, []);

  useEffect(() => {
    if (!isFamily) {
      void searchStudents('');
    }
    if (canAdjustRequest) {
      void apiRequest<{ accounts?: LedgerAccountItem[]; items?: LedgerAccountItem[] }>(
        '/api/finance/ledger/accounts?active=true',
      )
        .then((res) => {
          const all = res.accounts ?? res.items ?? [];
          setLedgerAccounts(all.filter((a) => !a.isControlAccount && a.isActive));
        })
        .catch(() => setLedgerAccounts([]));
    }
  }, [isFamily, canAdjustRequest, searchStudents]);

  const loadWallet = useCallback(async (studentId: string) => {
    if (!studentId) return;
    setLoading(true);
    setError(null);
    try {
      const [wRes, tRes, invRes] = await Promise.all([
        apiRequest<StudentWalletSummaryDto>(`/api/finance/students/${studentId}/wallet`),
        apiRequest<{ items: WalletTransactionItemDto[] }>(
          `/api/finance/students/${studentId}/wallet/transactions?pageSize=50`,
        ),
        apiRequest<{ invoices?: OutstandingInvoiceOption[]; items?: OutstandingInvoiceOption[] }>(
          `/api/finance/students/${studentId}/outstanding-invoices`,
        ).catch(() => ({
          invoices: [] as OutstandingInvoiceOption[],
          items: [] as OutstandingInvoiceOption[],
        })),
      ]);
      setSummary(wRes);
      setTransactions(tRes.items);
      const allInv = invRes.invoices ?? invRes.items ?? [];
      setInvoices(allInv.filter((i) => i.status !== 'cancelled' && i.status !== 'paid'));
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load student credit wallet.');
      setSummary(null);
      setTransactions([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (selectedStudentId) {
      void loadWallet(selectedStudentId);
    }
  }, [selectedStudentId, loadWallet]);

  async function handleFreezeConfirm(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedStudentId || !freezeModal) return;
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/finance/students/${selectedStudentId}/wallet/${freezeModal}`, {
        method: 'POST',
        body: JSON.stringify({ reason: freezeReason.trim() }),
      });
      setNotice(freezeModal === 'freeze' ? 'Wallet frozen.' : 'Wallet unfrozen and active.');
      setFreezeModal(null);
      setFreezeReason('');
      await loadWallet(selectedStudentId);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to update wallet status.');
    }
  }

  async function handleApplyWallet(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedStudentId) return;
    setError(null);
    setNotice(null);
    try {
      const idemKey = `wa-${selectedStudentId.slice(0, 8)}-${Date.now()}`;
      const res = await apiRequest<{ invoiceNumber: string; appliedAmount: string }>(
        `/api/finance/students/${selectedStudentId}/wallet/apply`,
        {
          method: 'POST',
          body: JSON.stringify({
            invoiceId: applyInvoiceId,
            amount: applyAmount,
            allocationDate: applyDate,
            reason: applyReason.trim(),
            idempotencyKey: idemKey,
          }),
        },
      );
      setNotice(`Applied ${money(res.appliedAmount)} from wallet to ${res.invoiceNumber}.`);
      setApplyAmount('');
      setApplyInvoiceId('');
      await loadWallet(selectedStudentId);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to apply wallet balance.');
    }
  }

  async function handleRequestAdjustment(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedStudentId) return;
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ approvalRequestNumber: string }>(
        `/api/finance/students/${selectedStudentId}/wallet/adjustments`,
        {
          method: 'POST',
          body: JSON.stringify({
            direction: adjDirection,
            amount: adjAmount,
            counterpartLedgerAccountId: adjCounterpartId,
            adjustmentDate: adjDate,
            reason: adjReason.trim(),
          }),
        },
      );
      setNotice(
        `Adjustment request ${res.approvalRequestNumber} submitted for second-user approval. Balance unchanged until approved.`,
      );
      setAdjAmount('');
      setAdjReason('');
      await loadWallet(selectedStudentId);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to submit adjustment request.');
    }
  }

  async function handleReverseTxSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedStudentId || !reversingTx) return;
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ approvalRequestNumber: string }>(
        `/api/finance/students/${selectedStudentId}/wallet/transactions/${reversingTx.id}/reverse`,
        {
          method: 'POST',
          body: JSON.stringify({ reason: reversalReason.trim(), reversalDate: today }),
        },
      );
      setNotice(`Wallet reversal request ${res.approvalRequestNumber} submitted for approval.`);
      setReversingTx(null);
      setReversalReason('');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to request wallet reversal.');
    }
  }

  return (
    <div className="space-y-6">
      <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">Student Credit Wallet</h2>
            <p className="text-xs text-slate-600">
              Balances are derived strictly from immutable signed transactions — never stored as mutable fields.
            </p>
          </div>
          {selectedStudentId && (
            <button
              type="button"
              onClick={() => void loadWallet(selectedStudentId)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Refresh
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {!isFamily ? (
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Search student
              </label>
              <div className="flex gap-2">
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
                  className="px-3 py-1.5 text-xs font-medium text-white bg-indigo-600 rounded-md hover:bg-indigo-700"
                >
                  Search
                </button>
              </div>
            </div>
          ) : null}

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Select student wallet
            </label>
            <select
              value={selectedStudentId}
              onChange={(e) => setSelectedStudentId(e.target.value)}
              className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md bg-white"
            >
              <option value="">Choose student...</option>
              {studentHits.map((st) => (
                <option key={st.id} value={st.id}>
                  {st.fullName} ({st.studentCode})
                </option>
              ))}
            </select>
          </div>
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

      {!selectedStudentId ? (
        <div className="bg-white border border-dashed border-slate-300 rounded-lg p-10 text-center">
          <Wallet className="w-8 h-8 text-slate-300 mx-auto mb-2" />
          <p className="text-sm font-medium text-slate-700">Select a student to inspect their credit wallet</p>
        </div>
      ) : loading ? (
        <p className="text-sm text-slate-500">Loading wallet balance and transactions...</p>
      ) : summary ? (
        <>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="text-xs text-slate-500">Student</p>
              <p className="text-sm font-semibold text-slate-900 mt-1">{summary.student.fullName}</p>
              <p className="text-xs font-mono text-slate-500">{summary.student.studentCode}</p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="text-xs text-slate-500">Derived Credit Balance</p>
              <p className="text-xl font-mono font-bold tabular-nums text-indigo-700 mt-1">
                {money(summary.currentBalance)}
              </p>
              <p className="text-[11px] text-slate-500">{summary.transactionCount} immutable transaction(s)</p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4 flex items-center justify-between gap-2">
              <div>
                <p className="text-xs text-slate-500">Wallet Status</p>
                <span
                  className={`inline-block mt-1 px-2 py-0.5 text-xs font-medium rounded border ${
                    summary.wallet?.status === 'frozen'
                      ? 'bg-amber-50 text-amber-800 border-amber-200'
                      : summary.wallet?.status === 'closed'
                        ? 'bg-slate-100 text-slate-700 border-slate-300'
                        : 'bg-emerald-50 text-emerald-800 border-emerald-200'
                  }`}
                >
                  {summary.wallet ? labelize(summary.wallet.status) : 'Active (Not Created)'}
                </span>
                {summary.wallet?.status === 'frozen' && summary.wallet.frozenReason && (
                  <p className="text-[11px] text-amber-700 mt-1">{summary.wallet.frozenReason}</p>
                )}
              </div>
              {canFreeze && summary.wallet?.status !== 'closed' && (
                <button
                  type="button"
                  onClick={() =>
                    setFreezeModal(summary.wallet?.status === 'frozen' ? 'unfreeze' : 'freeze')
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
                >
                  {summary.wallet?.status === 'frozen' ? (
                    <>
                      <Unlock className="w-3.5 h-3.5" /> Unfreeze
                    </>
                  ) : (
                    <>
                      <Lock className="w-3.5 h-3.5" /> Freeze
                    </>
                  )}
                </button>
              )}
            </div>
          </div>

          {!isFamily && (canApply || canAdjustRequest) && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {canApply && (
                <form
                  onSubmit={handleApplyWallet}
                  className="bg-white border border-slate-200 rounded-lg p-4 space-y-3"
                >
                  <h3 className="text-sm font-semibold text-slate-900">
                    Apply Wallet Credit to Invoice
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Posts DR 2200 Wallet Liability / CR 1100 Accounts Receivable. Only GL-recognized invoices are eligible.
                  </p>
                  <select
                    required
                    value={applyInvoiceId}
                    onChange={(e) => setApplyInvoiceId(e.target.value)}
                    className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md bg-white"
                  >
                    <option value="">Select outstanding invoice...</option>
                    {invoices.map((inv) => (
                      <option
                        key={inv.id}
                        value={inv.id}
                        disabled={inv.accountingStatus !== 'gl_posted'}
                      >
                        {inv.invoiceNumber} · {inv.billingPeriod} · Due {money(inv.balanceAmount)}
                        {inv.accountingStatus !== 'gl_posted' ? ' (Legacy — excluded)' : ''}
                      </option>
                    ))}
                  </select>
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      required
                      type="number"
                      step="0.01"
                      min="0.01"
                      value={applyAmount}
                      onChange={(e) => setApplyAmount(e.target.value)}
                      placeholder="Amount"
                      className="px-3 py-1.5 text-sm border border-slate-300 rounded-md"
                    />
                    <input
                      required
                      type="date"
                      value={applyDate}
                      onChange={(e) => setApplyDate(e.target.value)}
                      className="px-3 py-1.5 text-sm border border-slate-300 rounded-md"
                    />
                  </div>
                  <input
                    required
                    type="text"
                    value={applyReason}
                    onChange={(e) => setApplyReason(e.target.value)}
                    placeholder="Reason"
                    className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md"
                  />
                  <button
                    type="submit"
                    disabled={summary.wallet?.status !== 'active'}
                    className="px-3 py-1.5 text-xs font-medium text-white bg-indigo-600 rounded-md hover:bg-indigo-700 disabled:opacity-40"
                  >
                    Apply Credit to Invoice
                  </button>
                </form>
              )}

              {canAdjustRequest && (
                <form
                  onSubmit={handleRequestAdjustment}
                  className="bg-white border border-slate-200 rounded-lg p-4 space-y-3"
                >
                  <h3 className="text-sm font-semibold text-slate-900">
                    Request Manual Wallet Adjustment
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Requires maker/checker approval by a second distinct user and an explicit verified counterpart ledger account.
                  </p>
                  <div className="grid grid-cols-3 gap-2">
                    <select
                      value={adjDirection}
                      onChange={(e) => setAdjDirection(e.target.value as 'credit' | 'debit')}
                      className="px-2.5 py-1.5 text-sm border border-slate-300 rounded-md bg-white"
                    >
                      <option value="credit">Credit (+)</option>
                      <option value="debit">Debit (-)</option>
                    </select>
                    <input
                      required
                      type="number"
                      step="0.01"
                      min="0.01"
                      value={adjAmount}
                      onChange={(e) => setAdjAmount(e.target.value)}
                      placeholder="Amount"
                      className="px-2.5 py-1.5 text-sm border border-slate-300 rounded-md"
                    />
                    <input
                      required
                      type="date"
                      value={adjDate}
                      onChange={(e) => setAdjDate(e.target.value)}
                      className="px-2.5 py-1.5 text-sm border border-slate-300 rounded-md"
                    />
                  </div>
                  <select
                    required
                    value={adjCounterpartId}
                    onChange={(e) => setAdjCounterpartId(e.target.value)}
                    className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md bg-white"
                  >
                    <option value="">Select verified counterpart ledger account...</option>
                    {ledgerAccounts.map((acc) => (
                      <option key={acc.id} value={acc.id}>
                        {acc.code} — {acc.name} ({labelize(acc.accountType)})
                      </option>
                    ))}
                  </select>
                  <input
                    required
                    minLength={3}
                    type="text"
                    value={adjReason}
                    onChange={(e) => setAdjReason(e.target.value)}
                    placeholder="Mandatory adjustment reason"
                    className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md"
                  />
                  <button
                    type="submit"
                    className="px-3 py-1.5 text-xs font-medium text-white bg-indigo-600 rounded-md hover:bg-indigo-700"
                  >
                    Submit Adjustment for Approval
                  </button>
                </form>
              )}
            </div>
          )}

          {/* Wallet Transaction History */}
          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">Wallet Transaction History</h3>
              <span className="text-xs font-mono text-slate-500">{transactions.length} shown</span>
            </div>
            {transactions.length === 0 ? (
              <p className="p-6 text-xs text-slate-500">No wallet transactions recorded yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                    <tr>
                      <th className="px-4 py-2 font-medium">Date</th>
                      <th className="px-4 py-2 font-medium">Type</th>
                      <th className="px-4 py-2 font-medium">Reason / Ref</th>
                      <th className="px-4 py-2 font-medium text-right">Amount</th>
                      {!isFamily && <th className="px-4 py-2 font-medium">Journal</th>}
                      {canAdjustRequest && <th className="px-4 py-2 font-medium text-right">Action</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {transactions.map((tx) => {
                      const isCredit = tx.direction === 'credit';
                      return (
                        <tr key={tx.id}>
                          <td className="px-4 py-2 whitespace-nowrap text-slate-600">
                            {new Date(tx.createdAt).toLocaleDateString()}
                          </td>
                          <td className="px-4 py-2 font-medium text-slate-800">
                            {labelize(tx.transactionType)}
                            {tx.isReversed && (
                              <span className="ml-1.5 text-[10px] text-rose-700 font-semibold">
                                (Reversed)
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-2 text-slate-600">
                            {tx.reason}
                            {tx.invoiceNumber && (
                              <span className="block font-mono text-[10px] text-slate-400">
                                {tx.invoiceNumber}
                              </span>
                            )}
                          </td>
                          <td
                            className={`px-4 py-2 text-right font-mono font-semibold tabular-nums ${
                              isCredit ? 'text-emerald-700' : 'text-rose-700'
                            }`}
                          >
                            {isCredit ? '+' : ''}
                            {money(tx.amount)}
                          </td>
                          {!isFamily && (
                            <td className="px-4 py-2 font-mono text-slate-500">
                              {tx.journalEntryNumber || '—'}
                            </td>
                          )}
                          {canAdjustRequest && (
                            <td className="px-4 py-2 text-right">
                              {!tx.isReversed && tx.transactionType !== 'reversal' ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setReversingTx(tx);
                                    setReversalReason('');
                                  }}
                                  className="inline-flex items-center gap-1 px-2 py-1 text-[11px] text-slate-700 border border-slate-300 rounded hover:bg-slate-50"
                                >
                                  <RotateCcw className="w-3 h-3" /> Reverse
                                </button>
                              ) : (
                                <span className="text-[11px] text-slate-400">—</span>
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
        </>
      ) : null}

      {freezeModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleFreezeConfirm}
            className="bg-white border border-slate-200 rounded-lg shadow-xl max-w-md w-full p-5 space-y-4"
          >
            <h3 className="text-base font-semibold text-slate-900">
              {freezeModal === 'freeze' ? 'Freeze Student Wallet' : 'Unfreeze Student Wallet'}
            </h3>
            <p className="text-xs text-slate-600">
              {freezeModal === 'freeze'
                ? 'Freezing immediately blocks wallet invoice applications, manual debits, and refunds.'
                : 'Unfreezing restores active wallet operations.'}
            </p>
            <textarea
              required
              minLength={3}
              rows={3}
              value={freezeReason}
              onChange={(e) => setFreezeReason(e.target.value)}
              placeholder="Mandatory reason..."
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setFreezeModal(null)}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 rounded-md"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-3 py-1.5 text-xs font-medium text-white bg-indigo-600 rounded-md"
              >
                Confirm {freezeModal === 'freeze' ? 'Freeze' : 'Unfreeze'}
              </button>
            </div>
          </form>
        </div>
      )}

      {reversingTx && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleReverseTxSubmit}
            className="bg-white border border-slate-200 rounded-lg shadow-xl max-w-md w-full p-5 space-y-4"
          >
            <h3 className="text-base font-semibold text-slate-900">
              Request Wallet Transaction Reversal
            </h3>
            <p className="text-xs text-slate-600">
              Reversing <span className="font-mono font-semibold">{labelize(reversingTx.transactionType)}</span>{' '}
              ({money(reversingTx.amount)}) submits a maker/checker approval request. No balance changes until a second user approves.
            </p>
            <textarea
              required
              minLength={3}
              rows={3}
              value={reversalReason}
              onChange={(e) => setReversalReason(e.target.value)}
              placeholder="Mandatory reversal reason..."
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setReversingTx(null)}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 rounded-md"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-3 py-1.5 text-xs font-medium text-white bg-indigo-600 rounded-md"
              >
                Submit Reversal Request
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
