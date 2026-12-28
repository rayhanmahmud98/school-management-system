import { useCallback, useEffect, useState } from 'react';
import { ApiClientError, apiRequest } from '../../lib/api.ts';
import { labelize, type AccountingOverviewData } from './types.ts';

interface FinanceOverviewPanelProps {
  money: (val: number | string) => string;
  onNavigate: (tab: 'invoices' | 'accounts' | 'ledger' | 'periods' | 'approvals' | 'reports') => void;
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
    return <p className="text-sm text-slate-500">Loading finance overview...</p>;
  }

  if (error) {
    return (
      <div className="p-4 text-sm text-rose-800 bg-rose-50 border border-rose-200 rounded-md">
        {error}
      </div>
    );
  }

  if (!data) {
    return null;
  }

  return (
    <div className="space-y-6">
      <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-700 leading-relaxed">
        <strong className="text-slate-900">Accounting cutover status: Foundation only.</strong>{' '}
        Legacy student fee invoices, payments, waivers, and sub-ledger records remain separate and are not double-posted into the new General Ledger. Only new Stage 6B account opening balances and double-entry journals appear under the General Ledger totals below. Fiscal calendar: {data.fiscalCalendar.rule} ({data.fiscalCalendar.timezone}).
      </div>

      <section className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900">
            New Double-Entry General Ledger
          </h2>
          <button
            type="button"
            onClick={() => onNavigate('ledger')}
            className="text-xs font-medium text-blue-700 hover:underline"
          >
            Open General Ledger
          </button>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <p className="text-xs text-slate-500">Liquid Account Balance</p>
            <p className="text-lg font-mono font-semibold tabular-nums text-slate-900 mt-1">
              {money(data.generalLedger.totalLiquidBalance)}
            </p>
            <button
              type="button"
              onClick={() => onNavigate('accounts')}
              className="mt-1 text-xs text-blue-700 hover:underline"
            >
              {data.generalLedger.activeFinancialAccounts} active account(s)
            </button>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <p className="text-xs text-slate-500">Posted Journals</p>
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
              className="mt-1 text-xs text-blue-700 hover:underline"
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
              className="mt-1 text-xs text-blue-700 hover:underline"
            >
              Review maker/checker queue
            </button>
          </div>
        </div>
      </section>

      <section className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900">
            Legacy Fee Sub-Ledger (Existing Student Billing)
          </h2>
          <button
            type="button"
            onClick={() => onNavigate('reports')}
            className="text-xs font-medium text-blue-700 hover:underline"
          >
            View legacy reports
          </button>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <p className="text-xs text-slate-500">Net Billed (Legacy)</p>
            <p className="text-lg font-mono font-semibold tabular-nums text-slate-900 mt-1">
              {money(data.legacySubLedger.netBilled)}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {data.legacySubLedger.invoiceCount} active invoice(s)
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <p className="text-xs text-slate-500">Collected (Legacy)</p>
            <p className="text-lg font-mono font-semibold tabular-nums text-emerald-700 mt-1">
              {money(data.legacySubLedger.collected)}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <p className="text-xs text-slate-500">Outstanding Dues</p>
            <p className="text-lg font-mono font-semibold tabular-nums text-slate-900 mt-1">
              {money(data.legacySubLedger.outstanding)}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <p className="text-xs text-slate-500">Overdue Invoices</p>
            <p className="text-lg font-mono font-semibold tabular-nums text-rose-700 mt-1">
              {data.legacySubLedger.overdueCount}
            </p>
            <button
              type="button"
              onClick={() => onNavigate('invoices')}
              className="mt-1 text-xs text-blue-700 hover:underline"
            >
              Manage student invoices
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
