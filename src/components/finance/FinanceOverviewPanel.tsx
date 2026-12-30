import { useCallback, useEffect, useState } from 'react';
import { Banknote, Landmark, RefreshCw, Smartphone } from 'lucide-react';
import { ApiClientError, apiRequest } from '../../lib/api.ts';
import { labelize, type AccountingOverviewData } from './types.ts';

export type OverviewTargetTab =
  | 'invoices'
  | 'collect'
  | 'payments'
  | 'allocations'
  | 'receipts'
  | 'wallets'
  | 'refunds'
  | 'reversals'
  | 'accounts'
  | 'transfers'
  | 'expense_categories'
  | 'expenses'
  | 'ledger'
  | 'financial_reports'
  | 'periods'
  | 'approvals'
  | 'reports';

interface FinanceOverviewPanelProps {
  money: (val: number | string) => string;
  onNavigate: (tab: OverviewTargetTab) => void;
}

export function FinanceOverviewPanel({ money, onNavigate }: FinanceOverviewPanelProps) {
  const [data, setData] = useState<AccountingOverviewData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<AccountingOverviewData>('/api/finance/accounting/overview');
      setData(res);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load accounting overview.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-16 bg-slate-100 rounded-lg animate-pulse" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((k) => (
            <div key={k} className="h-24 bg-slate-100 rounded-lg animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="p-4 text-sm text-rose-800 bg-rose-50 border border-rose-200 rounded-md flex items-center justify-between gap-2">
        <span>{error}</span>
        <button
          type="button"
          onClick={() => void load()}
          className="px-2.5 py-1 text-xs font-medium bg-white border border-rose-300 rounded hover:bg-rose-100"
        >
          Retry
        </button>
      </div>
    );
  }

  if (!data) {
    return null;
  }

  const s6c = data.stage6c;
  const accountSummaryIcon = (type: 'cash' | 'bank' | 'mfs') =>
    type === 'cash' ? (
      <Banknote className="w-4 h-4 text-emerald-600" aria-hidden="true" />
    ) : type === 'bank' ? (
      <Landmark className="w-4 h-4 text-indigo-600" aria-hidden="true" />
    ) : (
      <Smartphone className="w-4 h-4 text-slate-600" aria-hidden="true" />
    );

  const glCtrl = data.glControlBalances;
  const glInv = data.glPostedInvoices;

  return (
    <div className="space-y-6">
      <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-700 leading-relaxed flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-3xl">
          <strong className="text-slate-900">Accounting cutover status: Segregated Legacy &amp; GL.</strong>{' '}
          Authoritative GL balances derive strictly from posted double-entry journal lines. Historical{' '}
          <span className="font-mono">legacy_unposted</span> invoices and operational sub-ledger
          totals are shown separately below and must not be added to GL totals. Fiscal calendar:{' '}
          {data.fiscalCalendar.rule} ({data.fiscalCalendar.timezone}).
        </div>
        <button
          type="button"
          onClick={() => void load()}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded hover:bg-slate-100 shrink-0"
        >
          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
          Refresh
        </button>
      </div>

      {/* Quick Actions */}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => onNavigate('collect')}
          className="px-3 py-1.5 text-xs font-medium text-white bg-indigo-600 hover:bg-indigo-700 rounded-md"
        >
          Collect Payment
        </button>
        <button
          type="button"
          onClick={() => onNavigate('financial_reports')}
          className="px-3 py-1.5 text-xs font-medium text-indigo-700 bg-white border border-indigo-200 hover:bg-indigo-50 rounded-md"
        >
          Financial Reports
        </button>
        <button
          type="button"
          onClick={() => onNavigate('payments')}
          className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
        >
          Payment History
        </button>
        <button
          type="button"
          onClick={() => onNavigate('receipts')}
          className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
        >
          Dual Receipts
        </button>
        <button
          type="button"
          onClick={() => onNavigate('refunds')}
          className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
        >
          Refunds
        </button>
        <button
          type="button"
          onClick={() => onNavigate('approvals')}
          className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
        >
          Approval Queue ({data.approvals.pendingCount})
        </button>
      </div>

      {/* 1. GL Totals */}
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900">
            GL-Recognized Totals &amp; Liquid Accounts
          </h2>
          <button
            type="button"
            onClick={() => onNavigate('ledger')}
            className="text-xs font-medium text-indigo-700 hover:underline"
          >
            Open General Ledger
          </button>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <p className="text-xs text-slate-500">Liquid Account Balance (Signed Tx)</p>
            <p className="text-lg font-mono font-semibold tabular-nums text-slate-900 mt-1">
              {money(data.generalLedger.totalLiquidBalance)}
            </p>
            <button
              type="button"
              onClick={() => onNavigate('accounts')}
              className="mt-1 text-xs text-indigo-700 hover:underline"
            >
              {data.generalLedger.activeFinancialAccounts} active account(s)
            </button>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <p className="text-xs text-slate-500">Posted Journal Entries</p>
            <p className="text-lg font-mono font-semibold tabular-nums text-slate-900 mt-1">
              {data.generalLedger.journalEntryCount}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {data.generalLedger.isBalanced ? 'Trial balance in equilibrium' : 'Balance mismatch detected'}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <p className="text-xs text-slate-500">Current Fiscal Period</p>
            <p className="text-lg font-mono font-semibold tabular-nums text-slate-900 mt-1">
              {data.fiscalPeriods.currentPeriodCode ?? 'Not set'}
            </p>
            <button
              type="button"
              onClick={() => onNavigate('periods')}
              className="mt-1 text-xs text-indigo-700 hover:underline"
            >
              {data.fiscalPeriods.currentPeriodStatus
                ? labelize(data.fiscalPeriods.currentPeriodStatus)
                : 'Generate fiscal year'}
              {' · '}
              {data.fiscalPeriods.openCount} open
            </button>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <p className="text-xs text-slate-500">Pending Approvals</p>
            <p className="text-lg font-mono font-semibold tabular-nums text-slate-900 mt-1">
              {data.approvals.pendingCount}
            </p>
            <button
              type="button"
              onClick={() => onNavigate('approvals')}
              className="mt-1 text-xs text-indigo-700 hover:underline"
            >
              Review maker/checker queue
            </button>
          </div>
        </div>

        {/* Account Type Summaries (Cash / Bank / MFS) */}
        {s6c && s6c.accountTypeSummaries.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            {s6c.accountTypeSummaries.map((sum) => (
              <div
                key={sum.accountType}
                className="bg-white border border-slate-200 rounded-lg p-4 flex items-center justify-between gap-3"
              >
                <div className="flex items-center gap-2.5">
                  {accountSummaryIcon(sum.accountType)}
                  <div>
                    <p className="text-xs font-medium text-slate-900">
                      {labelize(sum.accountType)} Accounts
                    </p>
                    <p className="text-[11px] text-slate-500">{sum.activeCount} active</p>
                  </div>
                </div>
                <span className="font-mono text-sm font-semibold tabular-nums text-slate-900">
                  {money(sum.totalBalance)}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 2. Authoritative GL Control Balances (journal_entry_lines) */}
      {glCtrl && (
        <section className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Authoritative GL Control Balances (Posted Journal Lines)
              </h2>
              <p className="text-[11px] text-slate-500">
                Sourced directly from posted <span className="font-mono">journal_entry_lines</span>.
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('financial_reports')}
              className="text-xs font-medium text-indigo-700 hover:underline shrink-0"
            >
              Compare vs sub-ledger
            </button>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
            <div className="bg-white border border-slate-200 rounded-lg p-3.5">
              <p className="text-[11px] text-slate-500">Student AR (1100)</p>
              <p className="text-sm font-mono font-semibold tabular-nums text-slate-900 mt-1">
                {money(glCtrl.accountsReceivable1100)}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-3.5">
              <p className="text-[11px] text-slate-500">Unalloc. (2100)</p>
              <p className="text-sm font-mono font-semibold tabular-nums text-slate-900 mt-1">
                {money(glCtrl.unallocatedReceipts2100)}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-3.5">
              <p className="text-[11px] text-slate-500">Wallet GL (2200)</p>
              <p className="text-sm font-mono font-semibold tabular-nums text-indigo-700 mt-1">
                {money(glCtrl.studentCreditWallet2200)}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-3.5">
              <p className="text-[11px] text-slate-500">Refunds Pay. (2300)</p>
              <p className="text-sm font-mono font-semibold tabular-nums text-amber-700 mt-1">
                {money(glCtrl.refundsPayable2300)}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-3.5">
              <p className="text-[11px] text-slate-500">Fee Revenue (4000+)</p>
              <p className="text-sm font-mono font-semibold tabular-nums text-emerald-700 mt-1">
                {money(glCtrl.feeRevenue4000Total)}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-3.5">
              <p className="text-[11px] text-slate-500">Op. Expenses (5000+)</p>
              <p className="text-sm font-mono font-semibold tabular-nums text-rose-700 mt-1">
                {money(glCtrl.operatingExpenses5000Total)}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-3.5">
              <p className="text-[11px] text-slate-500">Recon Var. (5800)</p>
              <p className="text-sm font-mono font-semibold tabular-nums text-slate-900 mt-1">
                {money(glCtrl.reconciliationVariance5800)}
              </p>
            </div>
          </div>
        </section>
      )}

      {/* 3. Operational Sub-Ledger Metrics (Stage 6C) */}
      {s6c && (
        <section className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Operational Sub-Ledger Activity (Receipts, Wallets, Refunds &amp; Reversals)
              </h2>
              <p className="text-[11px] text-slate-500">
                Operational sub-ledger figures — verify against GL control balances above in Financial Reports.
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('allocations')}
              className="text-xs font-medium text-indigo-700 hover:underline shrink-0"
            >
              View allocations
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="text-xs text-slate-500">Collected (GL-Posted Payments)</p>
              <p className="text-base font-mono font-semibold tabular-nums text-emerald-700 mt-1">
                {money(s6c.glCollectedAmount)}
              </p>
              <p className="mt-1 text-[11px] text-slate-500">{s6c.glPaymentCount} payment(s)</p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="text-xs text-slate-500">Unallocated Receipts (Sub-Ledger)</p>
              <p className="text-base font-mono font-semibold tabular-nums text-slate-900 mt-1">
                {money(s6c.unallocatedReceiptsAmount)}
              </p>
              <button
                type="button"
                onClick={() => onNavigate('payments')}
                className="mt-1 text-[11px] text-indigo-700 hover:underline"
              >
                Allocate payments
              </button>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="text-xs text-slate-500">Wallet Sub-Ledger Balance</p>
              <p className="text-base font-mono font-semibold tabular-nums text-indigo-700 mt-1">
                {money(s6c.walletLiabilityBalance)}
              </p>
              <button
                type="button"
                onClick={() => onNavigate('wallets')}
                className="mt-1 text-[11px] text-indigo-700 hover:underline"
              >
                {s6c.walletCount} wallet(s) · compare GL 2200
              </button>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="text-xs text-slate-500">Pending Approval Refunds (Not Posted)</p>
              <p className="text-base font-mono font-semibold tabular-nums text-amber-700 mt-1">
                {money(s6c.refundsPendingApprovalAmount ?? s6c.refundsPendingAmount)}
              </p>
              <button
                type="button"
                onClick={() => onNavigate('refunds')}
                className="mt-1 text-[11px] text-slate-500 hover:text-indigo-700"
              >
                {s6c.refundsPendingApprovalCount ?? s6c.refundsPendingCount} pending · Approved:{' '}
                {money(s6c.refundsApprovedPayableAmount ?? '0.00')}
              </button>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="text-xs text-slate-500">Payment Reversals</p>
              <p className="text-base font-mono font-semibold tabular-nums text-rose-700 mt-1">
                {money(s6c.paymentReversalsAmount)}
              </p>
              <button
                type="button"
                onClick={() => onNavigate('reversals')}
                className="mt-1 text-[11px] text-indigo-700 hover:underline"
              >
                {s6c.paymentReversalsCount} reversed
              </button>
            </div>
          </div>
        </section>
      )}

      {/* 4. GL-Posted Invoices (Separate from Legacy) */}
      {glInv && (
        <section className="space-y-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              GL-Posted Invoices (<span className="font-mono text-xs">accounting_status = gl_posted</span>)
            </h2>
            <p className="text-[11px] text-slate-500">
              Post-cutover invoices recognized in the General Ledger (separate from legacy_unposted below).
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="text-xs text-slate-500">Total Invoiced (GL-Posted)</p>
              <p className="text-lg font-mono font-semibold tabular-nums text-slate-900 mt-1">
                {money(glInv.netBilled)}
              </p>
              <p className="mt-1 text-xs text-slate-500">{glInv.invoiceCount} invoice(s)</p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="text-xs text-slate-500">Collected (GL-Posted)</p>
              <p className="text-lg font-mono font-semibold tabular-nums text-emerald-700 mt-1">
                {money(glInv.collected)}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="text-xs text-slate-500">Outstanding (GL-Posted)</p>
              <p className="text-lg font-mono font-semibold tabular-nums text-slate-900 mt-1">
                {money(glInv.outstanding)}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="text-xs text-slate-500">Overdue (GL-Posted)</p>
              <p className="text-lg font-mono font-semibold tabular-nums text-rose-700 mt-1">
                {glInv.overdueCount}
              </p>
            </div>
          </div>
        </section>
      )}

      {/* 5. Legacy Operational Sub-Ledger (legacy_unposted ONLY) */}
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Legacy Operational Fee Sub-Ledger (<span className="font-mono text-xs">legacy_unposted</span> only)
            </h2>
            <p className="text-[11px] text-slate-500">
              Pre-cutover unposted student billing totals only. Do NOT add to GL-posted invoices or
              General Ledger balances above.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('reports')}
            className="text-xs font-medium text-indigo-700 hover:underline shrink-0"
          >
            View legacy unposted reports
          </button>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-slate-50/70 border border-slate-200 rounded-lg p-4">
            <p className="text-xs text-slate-500">Total Invoiced (Legacy Unposted)</p>
            <p className="text-lg font-mono font-semibold tabular-nums text-slate-900 mt-1">
              {money(data.legacySubLedger.netBilled)}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {data.legacySubLedger.invoiceCount} unposted invoice(s)
            </p>
          </div>
          <div className="bg-slate-50/70 border border-slate-200 rounded-lg p-4">
            <p className="text-xs text-slate-500">Collected (Legacy Unposted)</p>
            <p className="text-lg font-mono font-semibold tabular-nums text-emerald-700 mt-1">
              {money(data.legacySubLedger.collected)}
            </p>
          </div>
          <div className="bg-slate-50/70 border border-slate-200 rounded-lg p-4">
            <p className="text-xs text-slate-500">Outstanding (Legacy Unposted)</p>
            <p className="text-lg font-mono font-semibold tabular-nums text-slate-900 mt-1">
              {money(data.legacySubLedger.outstanding)}
            </p>
          </div>
          <div className="bg-slate-50/70 border border-slate-200 rounded-lg p-4">
            <p className="text-xs text-slate-500">Overdue (Legacy Unposted)</p>
            <p className="text-lg font-mono font-semibold tabular-nums text-rose-700 mt-1">
              {data.legacySubLedger.overdueCount}
            </p>
            <button
              type="button"
              onClick={() => onNavigate('invoices')}
              className="mt-1 text-xs text-indigo-700 hover:underline"
            >
              Manage student invoices
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
