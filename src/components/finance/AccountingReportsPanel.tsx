import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Download, Info, RefreshCw, ShieldAlert } from 'lucide-react';
import type { AuthenticatedUser } from '../../../shared/schemas/auth.ts';
import { ApiClientError, apiRequest } from '../../lib/api.ts';
import { can } from '../../lib/permissions.ts';
import { downloadAttachmentBlob } from './stage6dHelpers.ts';
import {
  labelize,
  type FinancialAccountItem,
  type FiscalPeriodItem,
  type JournalDetailItem,
  type LedgerAccountItem,
} from './types.ts';

type ReportTabKey =
  | 'trial_balance'
  | 'general_ledger'
  | 'journal_register'
  | 'income_expenditure'
  | 'balance_sheet'
  | 'account_statement'
  | 'fee_revenue'
  | 'expenses'
  | 'receivables_liabilities'
  | 'integrity_diagnostics';

const REPORT_TABS: Array<{ key: ReportTabKey; label: string; exportKey: string }> = [
  { key: 'trial_balance', label: 'Trial balance', exportKey: 'trial-balance' },
  { key: 'general_ledger', label: 'General ledger', exportKey: 'general-ledger' },
  { key: 'journal_register', label: 'Journal register', exportKey: 'journal-register' },
  { key: 'income_expenditure', label: 'Income & expenditure', exportKey: 'income-expenditure' },
  { key: 'balance_sheet', label: 'Balance sheet', exportKey: 'balance-sheet' },
  { key: 'account_statement', label: 'Account statements', exportKey: 'account-statement' },
  { key: 'fee_revenue', label: 'Fee revenue', exportKey: 'fee-revenue' },
  { key: 'expenses', label: 'Expense reports', exportKey: 'expense-report' },
  {
    key: 'receivables_liabilities',
    label: 'Receivables & liabilities',
    exportKey: 'receivables-liabilities',
  },
  {
    key: 'integrity_diagnostics',
    label: 'Integrity diagnostics',
    exportKey: 'integrity-diagnostics',
  },
];

interface AccountingReportsPanelProps {
  currentUser: AuthenticatedUser;
  today: string;
  money: (val: number | string) => string;
}

interface TrialBalanceFullDto {
  accountingBasis?: string;
  from?: string | null;
  asOf: string | null;
  periodId: string | null;
  periodCode?: string | null;
  periodName?: string | null;
  accounts: Array<{
    id: string;
    code: string;
    name: string;
    accountType: string;
    normalBalance: string;
    openingDebit?: string;
    openingCredit?: string;
    periodDebit?: string;
    periodCredit?: string;
    closingDebit?: string;
    closingCredit?: string;
    totalDebit: string;
    totalCredit: string;
    netBalance: string;
  }>;
  totalOpeningDebits?: string;
  totalOpeningCredits?: string;
  totalPeriodDebits?: string;
  totalPeriodCredits?: string;
  totalClosingDebits?: string;
  totalClosingCredits?: string;
  openingDifference?: string;
  periodDifference?: string;
  closingDifference?: string;
  totalDebits: string;
  totalCredits: string;
  isBalanced: boolean;
}

interface GeneralLedgerReportDto {
  accountingBasis: string;
  account: { id: string; code: string; name: string; accountType: string; normalBalance: string };
  period: { from: string | null; to: string | null; periodCode: string | null; periodName: string | null };
  openingBalance: string;
  periodDebitTotal: string;
  periodCreditTotal: string;
  closingBalance: string;
  total: number;
  page: number;
  pageSize: number;
  items: Array<{
    id: string;
    journalEntryId: string;
    entryNumber: string;
    entryDate: string;
    sourceType: string;
    sourceId: string;
    lineNumber: number;
    description: string;
    memo: string | null;
    debitAmount: string;
    creditAmount: string;
    runningBalance: string;
  }>;
}

interface JournalRegisterDto {
  accountingBasis: string;
  total: number;
  page: number;
  pageSize: number;
  items: Array<{
    id: string;
    entryNumber: string;
    entryDate: string;
    fiscalPeriodCode: string;
    sourceType: string;
    sourceId: string;
    description: string;
    status: string;
    reversalOfEntryId: string | null;
    reversedByEntryId: string | null;
    totalDebit: string;
    totalCredit: string;
    lineCount: number;
    createdByName: string | null;
    postedByName: string | null;
  }>;
}

interface StatementLine {
  id: string;
  code: string;
  name: string;
  totalDebit: string;
  totalCredit: string;
  amount: string;
}

interface IncomeExpenditureDto {
  accountingBasis: string;
  period: { from: string | null; to: string | null; periodCode: string | null; periodName: string | null };
  basisNote: string;
  income: StatementLine[];
  expenditure: StatementLine[];
  totalIncome: string;
  totalExpenditure: string;
  surplusOrDeficit: string;
  isSurplus: boolean;
}

interface BalanceSheetDto {
  accountingBasis: string;
  asOf: string | null;
  periodCode: string | null;
  periodName: string | null;
  historicalLimitationNote: string;
  assets: StatementLine[];
  liabilities: StatementLine[];
  equity: StatementLine[];
  totalAssets: string;
  totalLiabilities: string;
  totalEquityOnly: string;
  unclosedAccumulatedSurplus: string;
  totalEquity: string;
  totalLiabilitiesAndEquity: string;
  difference: string;
  isBalanced: boolean;
}

interface AccountStatementDto {
  account: {
    id: string;
    code: string;
    name: string;
    accountType: string;
    accountNumberMasked: string | null;
    openingBalanceMetadata: string;
    openingBalanceDate: string;
    currentBalance: string;
    status: string;
  };
  statementPeriod: {
    from: string | null;
    to: string | null;
    openingBalance: string;
    periodMovement: string;
    closingBalance: string;
    note: string;
  };
  total: number;
  page: number;
  pageSize: number;
  items: Array<{
    id: string;
    journalEntryId: string;
    journalEntryNumber: string;
    transactionDate: string;
    direction: 'inflow' | 'outflow';
    amount: string;
    inflowAmount: string;
    outflowAmount: string;
    runningBalance: string;
    sourceType: string;
    sourceId: string;
    externalReference: string | null;
    description: string;
    recordedByName: string | null;
  }>;
}

interface FeeRevenueReportDto {
  accountingBasis: string;
  period: { from: string | null; to: string | null; periodCode: string | null; periodName: string | null };
  glTotalRevenue: string;
  byLedgerAccount: Array<{ code: string; name: string; debit: string; credit: string; netRevenue: string }>;
  byCategory: Array<{ categoryName: string; ledgerCode: string; debit: string; credit: string; netRevenue: string }>;
  legacyUnpostedSeparate: {
    accountingBasis: string;
    invoiceCount: number;
    netBilled: string;
    collected: string;
    outstanding: string;
    note: string;
  };
}

interface ExpenseReportDto {
  accountingBasis: string;
  period: { from: string | null; to: string | null; periodCode: string | null; periodName: string | null };
  glTotalPostedExpense: string;
  byLedgerAccount: Array<{ code: string; name: string; debit: string; credit: string; netExpense: string }>;
  byCategory: Array<{ categoryName: string; ledgerCode: string; debit: string; credit: string; netExpense: string }>;
  byFinancialAccount: Array<{
    accountCode: string;
    accountName: string;
    netPostedExpenseOutflow: string;
    transactionCount: number;
  }>;
  operationalVoucherPipeline: {
    pendingApprovalCount: number;
    pendingApprovalAmount: string;
    approvedUnpaidCount: number;
    approvedUnpaidAmount: string;
    paidCount: number;
    paidAmount: string;
    reversedCount: number;
    reversedAmount: string;
    note: string;
  };
}

interface AgingBucketDto {
  current: string;
  days_1_30: string;
  days_31_60: string;
  days_61_90: string;
  days_90_plus: string;
  total: string;
  invoiceCount: number;
}

interface ReceivablesLiabilitiesDto {
  asOf: string;
  glBalances: {
    source: string;
    accountsReceivable1100: string;
    unallocatedReceipts2100: string;
    studentCreditWallet2200: string;
    refundsPayable2300: string;
    reconciliationVariance5800: string;
  };
  receivablesAging: {
    glPostedInvoices: AgingBucketDto;
    legacyUnpostedInvoices: AgingBucketDto;
    note: string;
  };
  operationalComparisons: {
    source: string;
    arGlPostedSubLedgerTotal: string;
    arVarianceVsGl1100: string;
    unallocatedReceiptsSubLedger: string;
    unallocatedVarianceVsGl2100: string;
    walletTransactionsSubLedger: string;
    walletVarianceVsGl2200: string;
    refundsApprovedSubLedger: string;
    refundsPendingApprovalNotPosted: string;
    refundsApprovedVarianceVsGl2300: string;
  };
}

interface IntegrityDiagnosticsDto {
  checkedAt: string;
  readOnly: true;
  autoRepairPerformed: false;
  summary: {
    totalFindings: number;
    criticalCount: number;
    warningCount: number;
    infoCount: number;
    legacyExpectedCount: number;
    isHealthy: boolean;
  };
  findings: Array<{
    id: string;
    code: string;
    severity: 'critical' | 'warning' | 'info';
    isLegacyExpected: boolean;
    targetType: string;
    targetReference: string;
    explanation: string;
    recommendedInvestigation: string;
  }>;
}

interface ExpenseCategoryOption {
  id: string;
  code: string;
  name: string;
}

function qsFrom(entries: Array<[string, string | number | undefined | null]>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of entries) {
    if (v !== undefined && v !== null && String(v).trim() !== '') {
      sp.set(k, String(v).trim());
    }
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}

function BasisTag({ label }: { label: string }) {
  return (
    <span className="inline-block text-[11px] font-medium uppercase tracking-wider text-slate-600">
      {label}
    </span>
  );
}

function AgingRow({ title, bucket, money }: { title: string; bucket: AgingBucketDto; money: (v: string) => string }) {
  return (
    <tr className="border-t border-slate-200">
      <td className="px-4 py-2.5 font-medium text-slate-900">
        {title}
        <span className="block text-[11px] font-normal text-slate-500">
          {bucket.invoiceCount} open invoice(s)
        </span>
      </td>
      <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums">{money(bucket.current)}</td>
      <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums">{money(bucket.days_1_30)}</td>
      <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums">{money(bucket.days_31_60)}</td>
      <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums">{money(bucket.days_61_90)}</td>
      <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums">{money(bucket.days_90_plus)}</td>
      <td className="px-4 py-2.5 text-right font-mono text-xs font-semibold tabular-nums text-slate-900">
        {money(bucket.total)}
      </td>
    </tr>
  );
}

export function AccountingReportsPanel({ currentUser, today, money }: AccountingReportsPanelProps) {
  const canExport = can(currentUser, 'reports.export');
  const [activeReport, setActiveReport] = useState<ReportTabKey>('trial_balance');
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Shared reference options
  const [periods, setPeriods] = useState<FiscalPeriodItem[]>([]);
  const [ledgerAccounts, setLedgerAccounts] = useState<LedgerAccountItem[]>([]);
  const [financialAccounts, setFinancialAccounts] = useState<FinancialAccountItem[]>([]);
  const [expenseCategories, setExpenseCategories] = useState<ExpenseCategoryOption[]>([]);

  // Shared filters
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState(today);
  const [asOfDate, setAsOfDate] = useState(today);
  const [periodId, setPeriodId] = useState('');
  const [ledgerAccountId, setLedgerAccountId] = useState('');
  const [financialAccountId, setFinancialAccountId] = useState('');
  const [expenseCategoryId, setExpenseCategoryId] = useState('');
  const [sourceType, setSourceType] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [page, setPage] = useState(1);

  // Report datasets
  const [trialBalance, setTrialBalance] = useState<TrialBalanceFullDto | null>(null);
  const [generalLedger, setGeneralLedger] = useState<GeneralLedgerReportDto | null>(null);
  const [journalRegister, setJournalRegister] = useState<JournalRegisterDto | null>(null);
  const [incomeExp, setIncomeExp] = useState<IncomeExpenditureDto | null>(null);
  const [balanceSheet, setBalanceSheet] = useState<BalanceSheetDto | null>(null);
  const [accountStatement, setAccountStatement] = useState<AccountStatementDto | null>(null);
  const [feeRevenue, setFeeRevenue] = useState<FeeRevenueReportDto | null>(null);
  const [expenseReport, setExpenseReport] = useState<ExpenseReportDto | null>(null);
  const [recLiab, setRecLiab] = useState<ReceivablesLiabilitiesDto | null>(null);
  const [diagnostics, setDiagnostics] = useState<IntegrityDiagnosticsDto | null>(null);

  // Journal detail modal
  const [journalDetail, setJournalDetail] = useState<JournalDetailItem | null>(null);
  const [journalLoading, setJournalLoading] = useState(false);

  // Load reference data once
  useEffect(() => {
    let active = true;
    void Promise.all([
      apiRequest<{ items: FiscalPeriodItem[] }>('/api/finance/periods').catch(() => ({ items: [] })),
      apiRequest<{ items: LedgerAccountItem[] }>('/api/finance/ledger/accounts').catch(() => ({ items: [] })),
      apiRequest<{ items: FinancialAccountItem[] }>('/api/finance/accounts').catch(() => ({ items: [] })),
      apiRequest<{ items: ExpenseCategoryOption[] }>('/api/finance/expense-categories').catch(() => ({ items: [] })),
    ]).then(([pRes, lRes, fRes, eRes]) => {
      if (!active) return;
      setPeriods(pRes.items);
      setLedgerAccounts(lRes.items);
      setFinancialAccounts(fRes.items);
      setExpenseCategories(eRes.items);
      if (lRes.items.length > 0) setLedgerAccountId((cur) => cur || lRes.items[0]!.id);
      if (fRes.items.length > 0) setFinancialAccountId((cur) => cur || fRes.items[0]!.id);
    });
    return () => {
      active = false;
    };
  }, []);

  const fetchActiveReport = useCallback(
    async (targetPage = page) => {
      setLoading(true);
      setError(null);
      try {
        switch (activeReport) {
          case 'trial_balance': {
            const q = qsFrom([
              ['from', fromDate],
              ['asOf', asOfDate],
              ['periodId', periodId],
            ]);
            setTrialBalance(await apiRequest<TrialBalanceFullDto>(`/api/finance/ledger/trial-balance${q}`));
            break;
          }
          case 'general_ledger': {
            if (!ledgerAccountId) {
              setGeneralLedger(null);
              return;
            }
            const q = qsFrom([
              ['ledgerAccountId', ledgerAccountId],
              ['from', fromDate],
              ['to', toDate],
              ['periodId', periodId],
              ['page', targetPage],
              ['pageSize', 50],
            ]);
            setGeneralLedger(
              await apiRequest<GeneralLedgerReportDto>(`/api/finance/reports/general-ledger${q}`),
            );
            break;
          }
          case 'journal_register': {
            const q = qsFrom([
              ['from', fromDate],
              ['to', toDate],
              ['sourceType', sourceType],
              ['search', searchTerm],
              ['page', targetPage],
              ['pageSize', 25],
            ]);
            setJournalRegister(
              await apiRequest<JournalRegisterDto>(`/api/finance/reports/journal-register${q}`),
            );
            break;
          }
          case 'income_expenditure': {
            const q = qsFrom([
              ['from', fromDate],
              ['to', toDate],
              ['periodId', periodId],
            ]);
            setIncomeExp(
              await apiRequest<IncomeExpenditureDto>(`/api/finance/reports/income-expenditure${q}`),
            );
            break;
          }
          case 'balance_sheet': {
            const q = qsFrom([
              ['asOf', asOfDate],
              ['periodId', periodId],
            ]);
            setBalanceSheet(
              await apiRequest<BalanceSheetDto>(`/api/finance/reports/balance-sheet${q}`),
            );
            break;
          }
          case 'account_statement': {
            if (!financialAccountId) {
              setAccountStatement(null);
              return;
            }
            const q = qsFrom([
              ['from', fromDate],
              ['to', toDate],
              ['page', targetPage],
              ['pageSize', 50],
            ]);
            setAccountStatement(
              await apiRequest<AccountStatementDto>(
                `/api/finance/accounts/${financialAccountId}/transactions${q}`,
              ),
            );
            break;
          }
          case 'fee_revenue': {
            const q = qsFrom([
              ['from', fromDate],
              ['to', toDate],
              ['periodId', periodId],
            ]);
            setFeeRevenue(await apiRequest<FeeRevenueReportDto>(`/api/finance/reports/fee-revenue${q}`));
            break;
          }
          case 'expenses': {
            const q = qsFrom([
              ['from', fromDate],
              ['to', toDate],
              ['periodId', periodId],
              ['categoryId', expenseCategoryId],
            ]);
            setExpenseReport(await apiRequest<ExpenseReportDto>(`/api/finance/reports/expenses${q}`));
            break;
          }
          case 'receivables_liabilities': {
            const q = qsFrom([['asOf', asOfDate]]);
            setRecLiab(
              await apiRequest<ReceivablesLiabilitiesDto>(
                `/api/finance/reports/receivables-liabilities${q}`,
              ),
            );
            break;
          }
          case 'integrity_diagnostics': {
            setDiagnostics(
              await apiRequest<IntegrityDiagnosticsDto>('/api/finance/reports/integrity-diagnostics'),
            );
            break;
          }
        }
      } catch (err) {
        setError(err instanceof ApiClientError ? err.message : 'Unable to load financial report.');
      } finally {
        setLoading(false);
      }
    },
    [
      activeReport,
      fromDate,
      toDate,
      asOfDate,
      periodId,
      ledgerAccountId,
      financialAccountId,
      expenseCategoryId,
      sourceType,
      searchTerm,
      page,
    ],
  );

  useEffect(() => {
    void fetchActiveReport(page);
  }, [activeReport, page, ledgerAccountId, financialAccountId, fetchActiveReport]);

  async function openJournal(id: string) {
    setJournalLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ entry: JournalDetailItem }>(`/api/finance/ledger/journals/${id}`);
      setJournalDetail(res.entry);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load journal entry.');
    } finally {
      setJournalLoading(false);
    }
  }

  async function handleExportCsv() {
    const meta = REPORT_TABS.find((t) => t.key === activeReport);
    if (!meta) return;
    setExporting(true);
    setError(null);
    try {
      let query = '';
      if (activeReport === 'trial_balance') {
        query = qsFrom([
          ['from', fromDate],
          ['asOf', asOfDate],
          ['periodId', periodId],
        ]);
      } else if (activeReport === 'general_ledger') {
        query = qsFrom([
          ['ledgerAccountId', ledgerAccountId],
          ['from', fromDate],
          ['to', toDate],
          ['periodId', periodId],
        ]);
      } else if (activeReport === 'journal_register') {
        query = qsFrom([
          ['from', fromDate],
          ['to', toDate],
          ['sourceType', sourceType],
          ['search', searchTerm],
        ]);
      } else if (activeReport === 'income_expenditure' || activeReport === 'fee_revenue') {
        query = qsFrom([
          ['from', fromDate],
          ['to', toDate],
          ['periodId', periodId],
        ]);
      } else if (activeReport === 'balance_sheet') {
        query = qsFrom([
          ['asOf', asOfDate],
          ['periodId', periodId],
        ]);
      } else if (activeReport === 'account_statement') {
        query = qsFrom([
          ['financialAccountId', financialAccountId],
          ['from', fromDate],
          ['to', toDate],
        ]);
      } else if (activeReport === 'expenses') {
        query = qsFrom([
          ['from', fromDate],
          ['to', toDate],
          ['periodId', periodId],
          ['categoryId', expenseCategoryId],
        ]);
      } else if (activeReport === 'receivables_liabilities') {
        query = qsFrom([['asOf', asOfDate]]);
      }

      await downloadAttachmentBlob(
        `/api/finance/reports/${meta.exportKey}/export${query}`,
        `school-monitor-${meta.exportKey}-${today}.csv`,
      );
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to export CSV report.');
    } finally {
      setExporting(false);
    }
  }

  const showPeriodFilter = [
    'trial_balance',
    'general_ledger',
    'income_expenditure',
    'balance_sheet',
    'fee_revenue',
    'expenses',
  ].includes(activeReport);
  const showDateRange = [
    'trial_balance',
    'general_ledger',
    'journal_register',
    'income_expenditure',
    'account_statement',
    'fee_revenue',
    'expenses',
  ].includes(activeReport);
  const showAsOf = ['trial_balance', 'balance_sheet', 'receivables_liabilities'].includes(activeReport);

  return (
    <div className="space-y-5">
      {/* Sub-navigation */}
      <div className="border-b border-slate-200 flex overflow-x-auto gap-4">
        {REPORT_TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => {
              setActiveReport(t.key);
              setPage(1);
              setError(null);
            }}
            className={`pb-2.5 text-xs font-medium border-b-2 whitespace-nowrap ${
              activeReport === t.key
                ? 'border-indigo-600 text-indigo-700'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Filter bar */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-end gap-3">
        {showPeriodFilter && (
          <label className="flex flex-col gap-1 text-[11px] font-medium text-slate-600">
            Fiscal period
            <select
              value={periodId}
              onChange={(e) => {
                setPeriodId(e.target.value);
                setPage(1);
              }}
              className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-slate-900 min-w-[160px]"
            >
              <option value="">All / custom dates</option>
              {periods.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.code} — {p.name}
                </option>
              ))}
            </select>
          </label>
        )}

        {activeReport === 'general_ledger' && (
          <label className="flex flex-col gap-1 text-[11px] font-medium text-slate-600">
            Ledger account
            <select
              value={ledgerAccountId}
              onChange={(e) => {
                setLedgerAccountId(e.target.value);
                setPage(1);
              }}
              className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-slate-900 min-w-[220px]"
            >
              {ledgerAccounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.code} — {a.name}
                </option>
              ))}
            </select>
          </label>
        )}

        {activeReport === 'account_statement' && (
          <label className="flex flex-col gap-1 text-[11px] font-medium text-slate-600">
            Financial account
            <select
              value={financialAccountId}
              onChange={(e) => {
                setFinancialAccountId(e.target.value);
                setPage(1);
              }}
              className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-slate-900 min-w-[220px]"
            >
              {financialAccounts.map((fa) => (
                <option key={fa.id} value={fa.id}>
                  {fa.code} — {fa.name} ({labelize(fa.accountType)})
                </option>
              ))}
            </select>
          </label>
        )}

        {activeReport === 'expenses' && (
          <label className="flex flex-col gap-1 text-[11px] font-medium text-slate-600">
            Expense category
            <select
              value={expenseCategoryId}
              onChange={(e) => {
                setExpenseCategoryId(e.target.value);
                setPage(1);
              }}
              className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-slate-900 min-w-[180px]"
            >
              <option value="">All categories</option>
              {expenseCategories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.code} — {c.name}
                </option>
              ))}
            </select>
          </label>
        )}

        {showDateRange && (
          <>
            <label className="flex flex-col gap-1 text-[11px] font-medium text-slate-600">
              From date
              <input
                type="date"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
                className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
              />
            </label>
            {activeReport !== 'trial_balance' && (
              <label className="flex flex-col gap-1 text-[11px] font-medium text-slate-600">
                To date
                <input
                  type="date"
                  value={toDate}
                  onChange={(e) => setToDate(e.target.value)}
                  className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                />
              </label>
            )}
          </>
        )}

        {showAsOf && (
          <label className="flex flex-col gap-1 text-[11px] font-medium text-slate-600">
            As of date
            <input
              type="date"
              value={asOfDate}
              onChange={(e) => setAsOfDate(e.target.value)}
              className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
            />
          </label>
        )}

        {activeReport === 'journal_register' && (
          <>
            <label className="flex flex-col gap-1 text-[11px] font-medium text-slate-600">
              Source type
              <input
                type="text"
                value={sourceType}
                onChange={(e) => setSourceType(e.target.value)}
                placeholder="e.g. payment, transfer"
                className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white w-40"
              />
            </label>
            <label className="flex flex-col gap-1 text-[11px] font-medium text-slate-600">
              Search
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Journal # or memo"
                className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white w-44"
              />
            </label>
          </>
        )}

        <div className="flex items-center gap-2 ml-auto">
          <button
            type="button"
            onClick={() => void fetchActiveReport(1)}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 rounded-md"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            {loading ? 'Loading...' : 'Apply'}
          </button>
          {canExport && (
            <button
              type="button"
              onClick={() => void handleExportCsv()}
              disabled={exporting || loading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-60 rounded-md"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              {exporting ? 'Exporting...' : 'Export CSV'}
            </button>
          )}
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="p-3 text-sm text-rose-800 bg-rose-50 border border-rose-200 rounded-md"
        >
          {error}
        </div>
      )}

      {loading && (
        <div className="bg-white border border-slate-200 rounded-lg p-6 text-sm text-slate-500">
          Loading report from posted general ledger...
        </div>
      )}

      {/* 1. Trial Balance */}
      {!loading && activeReport === 'trial_balance' && trialBalance && (
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
            <div>
              <BasisTag label="Posted GL · Double-Entry" />
              <h3 className="text-sm font-semibold text-slate-900">
                Trial Balance {trialBalance.periodCode ? `(${trialBalance.periodCode})` : ''}
              </h3>
              <p className="text-xs text-slate-500">
                From: {trialBalance.from ?? 'Inception'} · As of: {trialBalance.asOf ?? 'All posted dates'}
              </p>
            </div>
            <div className="flex items-center gap-1.5 text-xs font-medium">
              {trialBalance.isBalanced ? (
                <span className="inline-flex items-center gap-1 text-emerald-700">
                  <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                  Balanced
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-rose-700">
                  <AlertTriangle className="w-4 h-4" aria-hidden="true" />
                  Imbalance detected ({money(trialBalance.closingDifference ?? '0.00')})
                </span>
              )}
            </div>
          </div>
          {trialBalance.accounts.length === 0 ? (
            <p className="p-6 text-sm text-slate-500">No posted journal activity in this range.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5">Code</th>
                    <th className="px-4 py-2.5">Account</th>
                    <th className="px-4 py-2.5">Type</th>
                    <th className="px-4 py-2.5 text-right">Opening Dr</th>
                    <th className="px-4 py-2.5 text-right">Opening Cr</th>
                    <th className="px-4 py-2.5 text-right">Period Dr</th>
                    <th className="px-4 py-2.5 text-right">Period Cr</th>
                    <th className="px-4 py-2.5 text-right">Closing Dr</th>
                    <th className="px-4 py-2.5 text-right">Closing Cr</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {trialBalance.accounts.map((a) => (
                    <tr key={a.id} className="hover:bg-slate-50">
                      <td className="px-4 py-2.5 font-mono text-slate-700">{a.code}</td>
                      <td className="px-4 py-2.5 font-medium text-slate-900">{a.name}</td>
                      <td className="px-4 py-2.5 text-slate-500">{labelize(a.accountType)}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums">{money(a.openingDebit ?? '0.00')}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums">{money(a.openingCredit ?? '0.00')}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums">{money(a.periodDebit ?? a.totalDebit)}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums">{money(a.periodCredit ?? a.totalCredit)}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums font-medium">{money(a.closingDebit ?? a.totalDebit)}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums font-medium">{money(a.closingCredit ?? a.totalCredit)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot className="bg-slate-50 border-t-2 border-slate-300 font-semibold text-slate-900">
                  <tr>
                    <td className="px-4 py-2.5" colSpan={3}>Totals</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">{money(trialBalance.totalOpeningDebits ?? '0.00')}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">{money(trialBalance.totalOpeningCredits ?? '0.00')}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">{money(trialBalance.totalPeriodDebits ?? trialBalance.totalDebits)}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">{money(trialBalance.totalPeriodCredits ?? trialBalance.totalCredits)}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">{money(trialBalance.totalClosingDebits ?? trialBalance.totalDebits)}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">{money(trialBalance.totalClosingCredits ?? trialBalance.totalCredits)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </section>
      )}

      {/* 2. General Ledger */}
      {!loading && activeReport === 'general_ledger' && generalLedger && (
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
            <div>
              <BasisTag label={`Posted GL · ${labelize(generalLedger.account.accountType)} (${generalLedger.account.normalBalance} normal)`} />
              <h3 className="text-sm font-semibold text-slate-900">
                {generalLedger.account.code} — {generalLedger.account.name}
              </h3>
            </div>
            <div className="flex flex-wrap gap-4 text-xs font-mono tabular-nums">
              <span>Opening: <strong>{money(generalLedger.openingBalance)}</strong></span>
              <span>Dr: <strong>{money(generalLedger.periodDebitTotal)}</strong></span>
              <span>Cr: <strong>{money(generalLedger.periodCreditTotal)}</strong></span>
              <span>Closing: <strong>{money(generalLedger.closingBalance)}</strong></span>
            </div>
          </div>
          {generalLedger.items.length === 0 ? (
            <p className="p-6 text-sm text-slate-500">No posted lines for this ledger account in the selected range.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5">Date</th>
                    <th className="px-4 py-2.5">Journal Ref</th>
                    <th className="px-4 py-2.5">Source</th>
                    <th className="px-4 py-2.5">Description</th>
                    <th className="px-4 py-2.5 text-right">Debit</th>
                    <th className="px-4 py-2.5 text-right">Credit</th>
                    <th className="px-4 py-2.5 text-right">Running Bal.</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {generalLedger.items.map((line) => (
                    <tr key={line.id} className="hover:bg-slate-50">
                      <td className="px-4 py-2.5 font-mono tabular-nums text-slate-600">{line.entryDate}</td>
                      <td className="px-4 py-2.5">
                        <button
                          type="button"
                          onClick={() => void openJournal(line.journalEntryId)}
                          className="font-mono text-indigo-700 hover:underline"
                        >
                          {line.entryNumber}
                        </button>
                      </td>
                      <td className="px-4 py-2.5 text-slate-500">{labelize(line.sourceType)}</td>
                      <td className="px-4 py-2.5 text-slate-800">
                        {line.description}
                        {line.memo && <span className="block text-[11px] text-slate-500">{line.memo}</span>}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums">{line.debitAmount !== '0.00' ? money(line.debitAmount) : '—'}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums">{line.creditAmount !== '0.00' ? money(line.creditAmount) : '—'}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums font-medium">{money(line.runningBalance)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="px-5 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
            <span>{generalLedger.total} line(s)</span>
            <div className="flex gap-2">
              <button type="button" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} className="px-2.5 py-1 border border-slate-300 rounded disabled:opacity-40">Prev</button>
              <button type="button" disabled={page * generalLedger.pageSize >= generalLedger.total} onClick={() => setPage((p) => p + 1)} className="px-2.5 py-1 border border-slate-300 rounded disabled:opacity-40">Next</button>
            </div>
          </div>
        </section>
      )}

      {/* 3. Journal Register */}
      {!loading && activeReport === 'journal_register' && journalRegister && (
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200">
            <BasisTag label="Posted GL · Immutable Entries" />
            <h3 className="text-sm font-semibold text-slate-900">Journal Register</h3>
          </div>
          {journalRegister.items.length === 0 ? (
            <p className="p-6 text-sm text-slate-500">No posted journals match the current filters.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5">Ref #</th>
                    <th className="px-4 py-2.5">Date / Period</th>
                    <th className="px-4 py-2.5">Source</th>
                    <th className="px-4 py-2.5">Description</th>
                    <th className="px-4 py-2.5 text-right">Debit</th>
                    <th className="px-4 py-2.5 text-right">Credit</th>
                    <th className="px-4 py-2.5">Posted By</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {journalRegister.items.map((j) => (
                    <tr key={j.id} className="hover:bg-slate-50">
                      <td className="px-4 py-2.5">
                        <button
                          type="button"
                          onClick={() => void openJournal(j.id)}
                          className="font-mono text-indigo-700 hover:underline font-medium"
                        >
                          {j.entryNumber}
                        </button>
                      </td>
                      <td className="px-4 py-2.5 font-mono tabular-nums text-slate-600">
                        {j.entryDate}
                        <span className="block text-[11px] text-slate-400">{j.fiscalPeriodCode}</span>
                      </td>
                      <td className="px-4 py-2.5 text-slate-600">{labelize(j.sourceType)}</td>
                      <td className="px-4 py-2.5 text-slate-800">
                        {j.description}
                        {j.reversalOfEntryId && <span className="block text-[11px] text-rose-700">Reversal entry</span>}
                        {j.reversedByEntryId && <span className="block text-[11px] text-amber-700">Reversed by later entry</span>}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums">{money(j.totalDebit)}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums">{money(j.totalCredit)}</td>
                      <td className="px-4 py-2.5 text-slate-600">{j.postedByName ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="px-5 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
            <span>{journalRegister.total} journal(s)</span>
            <div className="flex gap-2">
              <button type="button" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} className="px-2.5 py-1 border border-slate-300 rounded disabled:opacity-40">Prev</button>
              <button type="button" disabled={page * journalRegister.pageSize >= journalRegister.total} onClick={() => setPage((p) => p + 1)} className="px-2.5 py-1 border border-slate-300 rounded disabled:opacity-40">Next</button>
            </div>
          </div>
        </section>
      )}

      {/* 4. Income & Expenditure Statement */}
      {!loading && activeReport === 'income_expenditure' && incomeExp && (
        <section className="space-y-4">
          <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-700">
            <strong className="text-slate-900">Accrual Basis (Posted GL only).</strong> {incomeExp.basisNote}
          </div>
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-900">
                Income &amp; Expenditure Statement {incomeExp.period.periodCode ? `(${incomeExp.period.periodCode})` : ''}
              </h3>
              <span className={`font-mono text-sm font-semibold tabular-nums ${incomeExp.isSurplus ? 'text-emerald-700' : 'text-rose-700'}`}>
                {incomeExp.isSurplus ? 'Net Surplus' : 'Net Deficit'}: {money(incomeExp.surplusOrDeficit)}
              </span>
            </div>
            <div className="grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
              <div className="p-5 space-y-3">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500">Income (Revenue)</h4>
                {incomeExp.income.length === 0 ? (
                  <p className="text-xs text-slate-500">No posted revenue in this period.</p>
                ) : (
                  <table className="w-full text-xs">
                    <tbody className="divide-y divide-slate-100">
                      {incomeExp.income.map((r) => (
                        <tr key={r.id}>
                          <td className="py-1.5 font-mono text-slate-500 w-16">{r.code}</td>
                          <td className="py-1.5 text-slate-800">{r.name}</td>
                          <td className="py-1.5 text-right font-mono tabular-nums">{money(r.amount)}</td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot className="border-t border-slate-300 font-semibold">
                      <tr>
                        <td className="pt-2" colSpan={2}>Total Income</td>
                        <td className="pt-2 text-right font-mono tabular-nums text-emerald-700">{money(incomeExp.totalIncome)}</td>
                      </tr>
                    </tfoot>
                  </table>
                )}
              </div>
              <div className="p-5 space-y-3">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500">Expenditure (Expenses)</h4>
                {incomeExp.expenditure.length === 0 ? (
                  <p className="text-xs text-slate-500">No posted expenses in this period.</p>
                ) : (
                  <table className="w-full text-xs">
                    <tbody className="divide-y divide-slate-100">
                      {incomeExp.expenditure.map((r) => (
                        <tr key={r.id}>
                          <td className="py-1.5 font-mono text-slate-500 w-16">{r.code}</td>
                          <td className="py-1.5 text-slate-800">{r.name}</td>
                          <td className="py-1.5 text-right font-mono tabular-nums">{money(r.amount)}</td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot className="border-t border-slate-300 font-semibold">
                      <tr>
                        <td className="pt-2" colSpan={2}>Total Expenditure</td>
                        <td className="pt-2 text-right font-mono tabular-nums text-rose-700">{money(incomeExp.totalExpenditure)}</td>
                      </tr>
                    </tfoot>
                  </table>
                )}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* 5. Balance Sheet */}
      {!loading && activeReport === 'balance_sheet' && balanceSheet && (
        <section className="space-y-4">
          <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-700 flex items-start gap-2">
            <Info className="w-4 h-4 text-slate-500 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{balanceSheet.historicalLimitationNote}</span>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <div>
                <BasisTag label="Posted GL · Cumulative" />
                <h3 className="text-sm font-semibold text-slate-900">
                  Balance Sheet as of {balanceSheet.asOf ?? 'All posted dates'}
                </h3>
              </div>
              {balanceSheet.isBalanced ? (
                <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
                  <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                  A = L + E balanced
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-xs font-medium text-rose-700">
                  <AlertTriangle className="w-4 h-4" aria-hidden="true" />
                  Difference: {money(balanceSheet.difference)}
                </span>
              )}
            </div>
            <div className="grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
              <div className="p-5 space-y-3">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500">Assets</h4>
                <table className="w-full text-xs">
                  <tbody className="divide-y divide-slate-100">
                    {balanceSheet.assets.map((r) => (
                      <tr key={r.id}>
                        <td className="py-1.5 font-mono text-slate-500 w-16">{r.code}</td>
                        <td className="py-1.5 text-slate-800">{r.name}</td>
                        <td className="py-1.5 text-right font-mono tabular-nums">{money(r.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="border-t-2 border-slate-300 font-semibold">
                    <tr>
                      <td className="pt-2" colSpan={2}>Total Assets</td>
                      <td className="pt-2 text-right font-mono tabular-nums">{money(balanceSheet.totalAssets)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
              <div className="p-5 space-y-5">
                <div className="space-y-2">
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500">Liabilities</h4>
                  <table className="w-full text-xs">
                    <tbody className="divide-y divide-slate-100">
                      {balanceSheet.liabilities.map((r) => (
                        <tr key={r.id}>
                          <td className="py-1.5 font-mono text-slate-500 w-16">{r.code}</td>
                          <td className="py-1.5 text-slate-800">{r.name}</td>
                          <td className="py-1.5 text-right font-mono tabular-nums">{money(r.amount)}</td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot className="border-t border-slate-200 font-medium">
                      <tr>
                        <td className="pt-1.5" colSpan={2}>Total Liabilities</td>
                        <td className="pt-1.5 text-right font-mono tabular-nums">{money(balanceSheet.totalLiabilities)}</td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
                <div className="space-y-2">
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500">Equity &amp; Accumulated Surplus</h4>
                  <table className="w-full text-xs">
                    <tbody className="divide-y divide-slate-100">
                      {balanceSheet.equity.map((r) => (
                        <tr key={r.id}>
                          <td className="py-1.5 font-mono text-slate-500 w-16">{r.code}</td>
                          <td className="py-1.5 text-slate-800">{r.name}</td>
                          <td className="py-1.5 text-right font-mono tabular-nums">{money(r.amount)}</td>
                        </tr>
                      ))}
                      <tr>
                        <td className="py-1.5 font-mono text-slate-400 w-16">—</td>
                        <td className="py-1.5 italic text-slate-700">Unclosed Accumulated Surplus / (Deficit)</td>
                        <td className="py-1.5 text-right font-mono tabular-nums">{money(balanceSheet.unclosedAccumulatedSurplus)}</td>
                      </tr>
                    </tbody>
                    <tfoot className="border-t-2 border-slate-300 font-semibold">
                      <tr>
                        <td className="pt-2" colSpan={2}>Total Liabilities &amp; Equity</td>
                        <td className="pt-2 text-right font-mono tabular-nums">{money(balanceSheet.totalLiabilitiesAndEquity)}</td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* 6. Financial Account Statements */}
      {!loading && activeReport === 'account_statement' && accountStatement && (
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
            <div>
              <BasisTag label="Signed Account Sub-Ledger" />
              <h3 className="text-sm font-semibold text-slate-900">
                {accountStatement.account.code} — {accountStatement.account.name}{' '}
                {accountStatement.account.accountNumberMasked ? `(${accountStatement.account.accountNumberMasked})` : ''}
              </h3>
              <p className="text-[11px] text-slate-500">{accountStatement.statementPeriod.note}</p>
            </div>
            <div className="flex flex-wrap gap-4 text-xs font-mono tabular-nums">
              <span>Opening: <strong>{money(accountStatement.statementPeriod.openingBalance)}</strong></span>
              <span>Movement: <strong>{money(accountStatement.statementPeriod.periodMovement)}</strong></span>
              <span>Closing: <strong>{money(accountStatement.statementPeriod.closingBalance)}</strong></span>
            </div>
          </div>
          {accountStatement.items.length === 0 ? (
            <p className="p-6 text-sm text-slate-500">No transactions recorded in this period.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5">Date</th>
                    <th className="px-4 py-2.5">Journal Ref</th>
                    <th className="px-4 py-2.5">Source</th>
                    <th className="px-4 py-2.5">Description</th>
                    <th className="px-4 py-2.5 text-right">Inflow</th>
                    <th className="px-4 py-2.5 text-right">Outflow</th>
                    <th className="px-4 py-2.5 text-right">Running Bal.</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {accountStatement.items.map((tx) => (
                    <tr key={tx.id} className="hover:bg-slate-50">
                      <td className="px-4 py-2.5 font-mono tabular-nums text-slate-600">{tx.transactionDate}</td>
                      <td className="px-4 py-2.5">
                        <button
                          type="button"
                          onClick={() => void openJournal(tx.journalEntryId)}
                          className="font-mono text-indigo-700 hover:underline"
                        >
                          {tx.journalEntryNumber}
                        </button>
                      </td>
                      <td className="px-4 py-2.5 text-slate-600">
                        {labelize(tx.sourceType)}
                        {tx.externalReference && <span className="block text-[11px] text-slate-400">Ref: {tx.externalReference}</span>}
                      </td>
                      <td className="px-4 py-2.5 text-slate-800">{tx.description}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums text-emerald-700">{tx.inflowAmount !== '0.00' ? money(tx.inflowAmount) : '—'}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums text-rose-700">{tx.outflowAmount !== '0.00' ? money(tx.outflowAmount) : '—'}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums font-medium">{money(tx.runningBalance)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* 7. Fee Revenue Report */}
      {!loading && activeReport === 'fee_revenue' && feeRevenue && (
        <div className="space-y-4">
          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <div>
                <BasisTag label="Posted GL · Accrual Fee Revenue" />
                <h3 className="text-sm font-semibold text-slate-900">Recognized Fee Revenue</h3>
              </div>
              <span className="font-mono text-base font-semibold tabular-nums text-emerald-700">
                {money(feeRevenue.glTotalRevenue)}
              </span>
            </div>
            <div className="grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
              <div className="p-5">
                <h4 className="text-xs font-semibold text-slate-600 mb-2">By Ledger Account</h4>
                {feeRevenue.byLedgerAccount.length === 0 ? (
                  <p className="text-xs text-slate-500">No posted fee revenue.</p>
                ) : (
                  <table className="w-full text-xs">
                    <tbody className="divide-y divide-slate-100">
                      {feeRevenue.byLedgerAccount.map((r) => (
                        <tr key={r.code}>
                          <td className="py-1.5 font-mono text-slate-500 w-16">{r.code}</td>
                          <td className="py-1.5">{r.name}</td>
                          <td className="py-1.5 text-right font-mono tabular-nums font-medium">{money(r.netRevenue)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
              <div className="p-5">
                <h4 className="text-xs font-semibold text-slate-600 mb-2">By Fee Category</h4>
                {feeRevenue.byCategory.length === 0 ? (
                  <p className="text-xs text-slate-500">No categorized posted revenue lines.</p>
                ) : (
                  <table className="w-full text-xs">
                    <tbody className="divide-y divide-slate-100">
                      {feeRevenue.byCategory.map((c, idx) => (
                        <tr key={`${c.categoryName}-${c.ledgerCode}-${idx}`}>
                          <td className="py-1.5 font-medium text-slate-800">{c.categoryName}</td>
                          <td className="py-1.5 font-mono text-slate-500 w-16">{c.ledgerCode}</td>
                          <td className="py-1.5 text-right font-mono tabular-nums font-medium">{money(c.netRevenue)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          </section>

          <section className="bg-slate-50 border border-slate-200 rounded-lg p-5 space-y-2">
            <BasisTag label="Separate · Legacy Unposted (Do Not Add to GL)" />
            <p className="text-xs text-slate-600">{feeRevenue.legacyUnpostedSeparate.note}</p>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pt-1 text-xs">
              <div><span className="text-slate-500 block">Invoices</span><strong className="font-mono">{feeRevenue.legacyUnpostedSeparate.invoiceCount}</strong></div>
              <div><span className="text-slate-500 block">Net Billed</span><strong className="font-mono">{money(feeRevenue.legacyUnpostedSeparate.netBilled)}</strong></div>
              <div><span className="text-slate-500 block">Collected</span><strong className="font-mono">{money(feeRevenue.legacyUnpostedSeparate.collected)}</strong></div>
              <div><span className="text-slate-500 block">Outstanding</span><strong className="font-mono">{money(feeRevenue.legacyUnpostedSeparate.outstanding)}</strong></div>
            </div>
          </section>
        </div>
      )}

      {/* 8. Expense Report */}
      {!loading && activeReport === 'expenses' && expenseReport && (
        <div className="space-y-4">
          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <div>
                <BasisTag label="Posted GL · Recognized Expenditure" />
                <h3 className="text-sm font-semibold text-slate-900">Posted Operating Expenses</h3>
              </div>
              <span className="font-mono text-base font-semibold tabular-nums text-rose-700">
                {money(expenseReport.glTotalPostedExpense)}
              </span>
            </div>
            <div className="grid grid-cols-1 lg:grid-cols-3 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 p-0">
              <div className="p-5">
                <h4 className="text-xs font-semibold text-slate-600 mb-2">By Ledger Account</h4>
                {expenseReport.byLedgerAccount.length === 0 ? (
                  <p className="text-xs text-slate-500">No posted expenses.</p>
                ) : (
                  <table className="w-full text-xs"><tbody className="divide-y divide-slate-100">
                    {expenseReport.byLedgerAccount.map((r) => (
                      <tr key={r.code}><td className="py-1 font-mono text-slate-500">{r.code}</td><td className="py-1">{r.name}</td><td className="py-1 text-right font-mono tabular-nums">{money(r.netExpense)}</td></tr>
                    ))}
                  </tbody></table>
                )}
              </div>
              <div className="p-5">
                <h4 className="text-xs font-semibold text-slate-600 mb-2">By Expense Category</h4>
                {expenseReport.byCategory.length === 0 ? (
                  <p className="text-xs text-slate-500">No categorized expenses.</p>
                ) : (
                  <table className="w-full text-xs"><tbody className="divide-y divide-slate-100">
                    {expenseReport.byCategory.map((r, i) => (
                      <tr key={`${r.categoryName}-${i}`}><td className="py-1">{r.categoryName}</td><td className="py-1 font-mono text-slate-500">{r.ledgerCode}</td><td className="py-1 text-right font-mono tabular-nums">{money(r.netExpense)}</td></tr>
                    ))}
                  </tbody></table>
                )}
              </div>
              <div className="p-5">
                <h4 className="text-xs font-semibold text-slate-600 mb-2">Net Outflow by Account</h4>
                {expenseReport.byFinancialAccount.length === 0 ? (
                  <p className="text-xs text-slate-500">No account outflows linked to expenses.</p>
                ) : (
                  <table className="w-full text-xs"><tbody className="divide-y divide-slate-100">
                    {expenseReport.byFinancialAccount.map((r) => (
                      <tr key={r.accountCode}><td className="py-1">{r.accountCode} · {r.accountName}</td><td className="py-1 text-right font-mono tabular-nums">{money(r.netPostedExpenseOutflow)}</td></tr>
                    ))}
                  </tbody></table>
                )}
              </div>
            </div>
          </section>

          <section className="bg-slate-50 border border-slate-200 rounded-lg p-5 space-y-2">
            <BasisTag label="Separate · Operational Voucher Pipeline" />
            <p className="text-xs text-slate-600">{expenseReport.operationalVoucherPipeline.note}</p>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pt-1 text-xs">
              <div><span className="text-slate-500 block">Pending Approval (Not Posted)</span><strong className="font-mono">{expenseReport.operationalVoucherPipeline.pendingApprovalCount} · {money(expenseReport.operationalVoucherPipeline.pendingApprovalAmount)}</strong></div>
              <div><span className="text-slate-500 block">Approved Unpaid (Not Posted)</span><strong className="font-mono text-amber-700">{expenseReport.operationalVoucherPipeline.approvedUnpaidCount} · {money(expenseReport.operationalVoucherPipeline.approvedUnpaidAmount)}</strong></div>
              <div><span className="text-slate-500 block">Paid Vouchers</span><strong className="font-mono text-emerald-700">{expenseReport.operationalVoucherPipeline.paidCount} · {money(expenseReport.operationalVoucherPipeline.paidAmount)}</strong></div>
              <div><span className="text-slate-500 block">Reversed Vouchers</span><strong className="font-mono text-rose-700">{expenseReport.operationalVoucherPipeline.reversedCount} · {money(expenseReport.operationalVoucherPipeline.reversedAmount)}</strong></div>
            </div>
          </section>
        </div>
      )}

      {/* 9. Receivables & Liabilities */}
      {!loading && activeReport === 'receivables_liabilities' && recLiab && (
        <div className="space-y-4">
          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200">
              <BasisTag label="Posted GL vs Operational Sub-Ledger" />
              <h3 className="text-sm font-semibold text-slate-900">Control Account Variance Check (as of {recLiab.asOf})</h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5">Account / Control</th>
                    <th className="px-4 py-2.5">GL Code</th>
                    <th className="px-4 py-2.5 text-right">GL Balance</th>
                    <th className="px-4 py-2.5 text-right">Operational Sub-Ledger</th>
                    <th className="px-4 py-2.5 text-right">Variance</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  <tr>
                    <td className="px-4 py-2.5 font-medium">Student Accounts Receivable</td>
                    <td className="px-4 py-2.5 font-mono">1100</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">{money(recLiab.glBalances.accountsReceivable1100)}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">{money(recLiab.operationalComparisons.arGlPostedSubLedgerTotal)}</td>
                    <td className={`px-4 py-2.5 text-right font-mono tabular-nums font-medium ${recLiab.operationalComparisons.arVarianceVsGl1100 === '0.00' ? 'text-emerald-700' : 'text-rose-700'}`}>{money(recLiab.operationalComparisons.arVarianceVsGl1100)}</td>
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5 font-medium">Unallocated Student Receipts</td>
                    <td className="px-4 py-2.5 font-mono">2100</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">{money(recLiab.glBalances.unallocatedReceipts2100)}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">{money(recLiab.operationalComparisons.unallocatedReceiptsSubLedger)}</td>
                    <td className={`px-4 py-2.5 text-right font-mono tabular-nums font-medium ${recLiab.operationalComparisons.unallocatedVarianceVsGl2100 === '0.00' ? 'text-emerald-700' : 'text-rose-700'}`}>{money(recLiab.operationalComparisons.unallocatedVarianceVsGl2100)}</td>
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5 font-medium">Student Credit Wallet Liability</td>
                    <td className="px-4 py-2.5 font-mono">2200</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">{money(recLiab.glBalances.studentCreditWallet2200)}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">{money(recLiab.operationalComparisons.walletTransactionsSubLedger)}</td>
                    <td className={`px-4 py-2.5 text-right font-mono tabular-nums font-medium ${recLiab.operationalComparisons.walletVarianceVsGl2200 === '0.00' ? 'text-emerald-700' : 'text-rose-700'}`}>{money(recLiab.operationalComparisons.walletVarianceVsGl2200)}</td>
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5 font-medium">
                      Refunds Payable (Approved)
                      <span className="block text-[11px] font-normal text-slate-500">
                        Pending approval (not posted): {money(recLiab.operationalComparisons.refundsPendingApprovalNotPosted)}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 font-mono">2300</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">{money(recLiab.glBalances.refundsPayable2300)}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">{money(recLiab.operationalComparisons.refundsApprovedSubLedger)}</td>
                    <td className={`px-4 py-2.5 text-right font-mono tabular-nums font-medium ${recLiab.operationalComparisons.refundsApprovedVarianceVsGl2300 === '0.00' ? 'text-emerald-700' : 'text-rose-700'}`}>{money(recLiab.operationalComparisons.refundsApprovedVarianceVsGl2300)}</td>
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5 font-medium">Reconciliation Variance</td>
                    <td className="px-4 py-2.5 font-mono">5800</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">{money(recLiab.glBalances.reconciliationVariance5800)}</td>
                    <td className="px-4 py-2.5 text-right text-slate-400">N/A</td>
                    <td className="px-4 py-2.5 text-right text-slate-400">N/A</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200">
              <h3 className="text-sm font-semibold text-slate-900">Student Receivables Aging (Segregated)</h3>
              <p className="text-xs text-slate-500">{recLiab.receivablesAging.note}</p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5">Segment</th>
                    <th className="px-4 py-2.5 text-right">Current</th>
                    <th className="px-4 py-2.5 text-right">1–30 d</th>
                    <th className="px-4 py-2.5 text-right">31–60 d</th>
                    <th className="px-4 py-2.5 text-right">61–90 d</th>
                    <th className="px-4 py-2.5 text-right">&gt;90 d</th>
                    <th className="px-4 py-2.5 text-right">Total</th>
                  </tr>
                </thead>
                <tbody>
                  <AgingRow title="GL-Posted Invoices (Backed by 1100)" bucket={recLiab.receivablesAging.glPostedInvoices} money={money} />
                  <AgingRow title="Legacy Unposted Invoices (Separate)" bucket={recLiab.receivablesAging.legacyUnpostedInvoices} money={money} />
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {/* 10. Read-only Integrity Diagnostics */}
      {!loading && activeReport === 'integrity_diagnostics' && diagnostics && (
        <section className="space-y-4">
          <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-700 flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-slate-600" aria-hidden="true" />
              <strong>Read-only diagnostics.</strong> No records are modified or auto-repaired. Checked at{' '}
              <span className="font-mono">{diagnostics.checkedAt.slice(0, 19).replace('T', ' ')}Z</span>
            </span>
            <span className="font-mono text-xs">
              Critical: <strong className={diagnostics.summary.criticalCount > 0 ? 'text-rose-700' : 'text-emerald-700'}>{diagnostics.summary.criticalCount}</strong>
              {' · '}Warning: <strong className={diagnostics.summary.warningCount > 0 ? 'text-amber-700' : 'text-slate-700'}>{diagnostics.summary.warningCount}</strong>
              {' · '}Info: <strong>{diagnostics.summary.infoCount}</strong>
              {diagnostics.summary.legacyExpectedCount > 0 ? ` (${diagnostics.summary.legacyExpectedCount} legacy)` : ''}
            </span>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            {diagnostics.findings.length === 0 ? (
              <p className="p-6 text-sm text-emerald-700 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                No accounting integrity anomalies detected.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                    <tr>
                      <th className="px-4 py-2.5">Severity</th>
                      <th className="px-4 py-2.5">Check Code</th>
                      <th className="px-4 py-2.5">Reference</th>
                      <th className="px-4 py-2.5">Explanation</th>
                      <th className="px-4 py-2.5">Recommended Investigation</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {diagnostics.findings.map((f) => (
                      <tr key={f.id}>
                        <td className={`px-4 py-2.5 font-semibold uppercase tracking-wide ${
                          f.severity === 'critical'
                            ? 'text-rose-700'
                            : f.severity === 'warning'
                              ? 'text-amber-700'
                              : 'text-slate-500'
                        }`}>
                          {f.severity}
                          {f.isLegacyExpected && <span className="block text-[10px] font-normal normal-case text-slate-500">Expected legacy</span>}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-slate-700">{f.code}</td>
                        <td className="px-4 py-2.5 font-mono text-slate-600">{f.targetReference}</td>
                        <td className="px-4 py-2.5 text-slate-800">{f.explanation}</td>
                        <td className="px-4 py-2.5 text-slate-600">{f.recommendedInvestigation}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      )}

      {/* Journal Detail Modal */}
      {(journalDetail || journalLoading) && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Journal entry detail"
          className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4"
        >
          <div className="bg-white border border-slate-200 rounded-lg p-6 w-full max-w-2xl space-y-4 max-h-[90vh] overflow-y-auto">
            {journalLoading && !journalDetail ? (
              <p className="text-sm text-slate-500">Loading journal details...</p>
            ) : journalDetail ? (
              <>
                <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-3">
                  <div>
                    <BasisTag label={`Posted Journal · ${journalDetail.fiscalPeriodCode}`} />
                    <h3 className="text-base font-semibold font-mono text-slate-900">
                      {journalDetail.entryNumber}
                    </h3>
                    <p className="text-xs text-slate-600 mt-0.5">{journalDetail.description}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setJournalDetail(null)}
                    className="px-2.5 py-1 text-xs border border-slate-300 rounded hover:bg-slate-50"
                  >
                    Close
                  </button>
                </div>
                <div className="text-xs text-slate-600 flex flex-wrap gap-4">
                  <span>Date: <strong className="font-mono">{journalDetail.entryDate}</strong></span>
                  <span>Source: <strong>{labelize(journalDetail.sourceType)}</strong></span>
                  <span>Created by: <strong>{journalDetail.createdByName ?? '—'}</strong></span>
                  <span>Approved by: <strong>{journalDetail.approvedByName ?? '—'}</strong></span>
                </div>
                <table className="w-full text-xs border border-slate-200">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                    <tr>
                      <th className="px-3 py-2 text-left">Code</th>
                      <th className="px-3 py-2 text-left">Account</th>
                      <th className="px-3 py-2 text-left">Memo</th>
                      <th className="px-3 py-2 text-right">Debit</th>
                      <th className="px-3 py-2 text-right">Credit</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {journalDetail.lines.map((l) => (
                      <tr key={l.id}>
                        <td className="px-3 py-2 font-mono">{l.accountCode}</td>
                        <td className="px-3 py-2">{l.accountName}</td>
                        <td className="px-3 py-2 text-slate-500">{l.memo ?? '—'}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">{l.debitAmount !== '0.00' ? money(l.debitAmount) : '—'}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">{l.creditAmount !== '0.00' ? money(l.creditAmount) : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
