import { Router, type Request } from 'express';
import {
  balanceSheetQuerySchema,
  expenseReportQuerySchema,
  feeRevenueReportQuerySchema,
  financeReportExportParamsSchema,
  generalLedgerQuerySchema,
  incomeExpenditureQuerySchema,
  listAccountTransactionsQuerySchema,
  listJournalsQuerySchema,
  receivablesLiabilitiesQuerySchema,
  trialBalanceQuerySchema,
  type FinanceReportExportKey,
} from '../../shared/schemas/finance.ts';
import { z } from 'zod';
import { withTransaction } from '../db/pool.ts';
import { buildCsv } from '../lib/csvExport.ts';
import { AppError } from '../lib/errors.ts';
import { requirePermission } from '../middleware/auth.ts';
import { parseWithZod } from '../middleware/validate.ts';
import {
  getFinancialAccountStatement,
  getTrialBalance,
} from '../repositories/accountingRepository.ts';
import { writeAuditLog } from '../repositories/userRepository.ts';
import {
  getBalanceSheetReport,
  getExpenseReport,
  getFeeRevenueReport,
  getGeneralLedgerReport,
  getIncomeExpenditureReport,
  getJournalRegisterReport,
  getReceivablesAndLiabilitiesReport,
  runFinancialIntegrityDiagnostics,
} from '../services/financeReportingService.ts';

export const financeReportsRouter = Router();

// Strictly block student/parent roles from all internal financial reporting & diagnostic endpoints.
financeReportsRouter.use((req, _res, next) => {
  if (req.auth?.role === 'student' || req.auth?.role === 'parent') {
    next(new AppError(403, 'FORBIDDEN', 'Internal financial reports are not available to family accounts.'));
    return;
  }
  next();
});

const journalRegisterQuerySchema = listJournalsQuerySchema.extend({
  search: z.string().trim().max(120).optional(),
});

function getClientMeta(req: Request) {
  return {
    ipAddress: typeof req.ip === 'string' && req.ip.trim() ? req.ip.trim().slice(0, 128) : null,
    userAgent:
      typeof req.headers['user-agent'] === 'string'
        ? req.headers['user-agent'].trim().slice(0, 512)
        : null,
  };
}

// 1. General Ledger Report (per ledger account)
financeReportsRouter.get(
  '/reports/general-ledger',
  requirePermission('finance.reports.read'),
  async (req, res) => {
    const filters = parseWithZod(generalLedgerQuerySchema, req.query);
    const data = await getGeneralLedgerReport(filters);
    res.status(200).json(data);
  },
);

// 2. Enhanced Journal Register (posted journals with search & postedBy)
financeReportsRouter.get(
  '/reports/journal-register',
  requirePermission('finance.reports.read'),
  async (req, res) => {
    const filters = parseWithZod(journalRegisterQuerySchema, req.query);
    const data = await getJournalRegisterReport(filters);
    res.status(200).json(data);
  },
);

// 3. Income & Expenditure Statement (accrual-basis posted GL)
financeReportsRouter.get(
  '/reports/income-expenditure',
  requirePermission('finance.reports.read'),
  async (req, res) => {
    const filters = parseWithZod(incomeExpenditureQuerySchema, req.query);
    const data = await getIncomeExpenditureReport(filters);
    res.status(200).json(data);
  },
);

// 4. Balance Sheet (posted GL)
financeReportsRouter.get(
  '/reports/balance-sheet',
  requirePermission('finance.reports.read'),
  async (req, res) => {
    const filters = parseWithZod(balanceSheetQuerySchema, req.query);
    const data = await getBalanceSheetReport(filters);
    res.status(200).json(data);
  },
);

// 5. Fee Revenue Report (posted GL + separate legacy_unposted)
financeReportsRouter.get(
  '/reports/fee-revenue',
  requirePermission('finance.reports.read'),
  async (req, res) => {
    const filters = parseWithZod(feeRevenueReportQuerySchema, req.query);
    const data = await getFeeRevenueReport(filters);
    res.status(200).json(data);
  },
);

// 6. Expense Report (posted GL vs approved unpaid vs pending approval)
financeReportsRouter.get(
  '/reports/expenses',
  requirePermission('finance.reports.read'),
  async (req, res) => {
    const filters = parseWithZod(expenseReportQuerySchema, req.query);
    const data = await getExpenseReport(filters);
    res.status(200).json(data);
  },
);

// 7. Receivables & Liabilities Report (GL 1100/2100/2200/2300/5800 + Aging)
financeReportsRouter.get(
  '/reports/receivables-liabilities',
  requirePermission('finance.reports.read'),
  async (req, res) => {
    const filters = parseWithZod(receivablesLiabilitiesQuerySchema, req.query);
    const data = await getReceivablesAndLiabilitiesReport(filters);
    res.status(200).json(data);
  },
);

// 8. Read-only Financial Integrity Diagnostics
financeReportsRouter.get(
  '/reports/integrity-diagnostics',
  requirePermission('finance.reports.read'),
  async (_req, res) => {
    const data = await runFinancialIntegrityDiagnostics();
    res.status(200).json(data);
  },
);

// 9. Scoped, Audited CSV Export Endpoint (CWE-1236 formula neutralization via shared buildCsv)
async function buildReportCsvDataset(
  report: FinanceReportExportKey,
  rawQuery: unknown,
): Promise<{ headers: string[]; keys: string[]; rows: Array<Record<string, unknown>> }> {
  switch (report) {
    case 'trial-balance': {
      const f = parseWithZod(trialBalanceQuerySchema, rawQuery);
      const tb = await getTrialBalance(f);
      const rows: Array<Record<string, unknown>> = tb.accounts.map((a) => ({ ...a }));
      rows.push({
        code: 'TOTAL',
        name: tb.isBalanced ? 'Balanced' : `UNBALANCED (diff ${tb.closingDifference})`,
        accountType: '',
        openingDebit: tb.totalOpeningDebits,
        openingCredit: tb.totalOpeningCredits,
        periodDebit: tb.totalPeriodDebits,
        periodCredit: tb.totalPeriodCredits,
        closingDebit: tb.totalClosingDebits,
        closingCredit: tb.totalClosingCredits,
      });
      return {
        headers: [
          'Code',
          'Account Name',
          'Type',
          'Opening Debit',
          'Opening Credit',
          'Period Debit',
          'Period Credit',
          'Closing Debit',
          'Closing Credit',
        ],
        keys: [
          'code',
          'name',
          'accountType',
          'openingDebit',
          'openingCredit',
          'periodDebit',
          'periodCredit',
          'closingDebit',
          'closingCredit',
        ],
        rows,
      };
    }
    case 'general-ledger': {
      const f = parseWithZod(generalLedgerQuerySchema, rawQuery);
      const gl = await getGeneralLedgerReport({ ...f, page: 1, pageSize: 200 });
      const rows: Array<Record<string, unknown>> = [
        {
          entryDate: gl.period.from ?? '',
          entryNumber: 'OPENING',
          sourceType: '',
          description: `${gl.account.code} - ${gl.account.name} Opening Balance`,
          debitAmount: '0.00',
          creditAmount: '0.00',
          runningBalance: gl.openingBalance,
        },
        ...gl.items.map((i) => ({ ...i })),
      ];
      return {
        headers: ['Date', 'Journal Ref', 'Source Type', 'Description', 'Debit', 'Credit', 'Running Balance'],
        keys: ['entryDate', 'entryNumber', 'sourceType', 'description', 'debitAmount', 'creditAmount', 'runningBalance'],
        rows,
      };
    }
    case 'journal-register': {
      const f = parseWithZod(journalRegisterQuerySchema, rawQuery);
      const jr = await getJournalRegisterReport({ ...f, page: 1, pageSize: 100 });
      return {
        headers: ['Journal Ref', 'Posting Date', 'Period', 'Source Type', 'Description', 'Total Debit', 'Total Credit', 'Status', 'Created By', 'Posted By'],
        keys: ['entryNumber', 'entryDate', 'fiscalPeriodCode', 'sourceType', 'description', 'totalDebit', 'totalCredit', 'status', 'createdByName', 'postedByName'],
        rows: jr.items.map((i) => ({ ...i })),
      };
    }
    case 'income-expenditure': {
      const f = parseWithZod(incomeExpenditureQuerySchema, rawQuery);
      const ie = await getIncomeExpenditureReport(f);
      const rows: Array<Record<string, unknown>> = [
        ...ie.income.map((i) => ({ section: 'Income', code: i.code, name: i.name, amount: i.amount })),
        { section: 'Total Income', code: '', name: '', amount: ie.totalIncome },
        ...ie.expenditure.map((e) => ({ section: 'Expenditure', code: e.code, name: e.name, amount: e.amount })),
        { section: 'Total Expenditure', code: '', name: '', amount: ie.totalExpenditure },
        { section: ie.isSurplus ? 'Net Surplus' : 'Net Deficit', code: '', name: '', amount: ie.surplusOrDeficit },
      ];
      return { headers: ['Section', 'Code', 'Account', 'Amount'], keys: ['section', 'code', 'name', 'amount'], rows };
    }
    case 'balance-sheet': {
      const f = parseWithZod(balanceSheetQuerySchema, rawQuery);
      const bs = await getBalanceSheetReport(f);
      const rows: Array<Record<string, unknown>> = [
        ...bs.assets.map((a) => ({ section: 'Asset', code: a.code, name: a.name, amount: a.amount })),
        { section: 'Total Assets', code: '', name: '', amount: bs.totalAssets },
        ...bs.liabilities.map((l) => ({ section: 'Liability', code: l.code, name: l.name, amount: l.amount })),
        { section: 'Total Liabilities', code: '', name: '', amount: bs.totalLiabilities },
        ...bs.equity.map((e) => ({ section: 'Equity', code: e.code, name: e.name, amount: e.amount })),
        { section: 'Unclosed Surplus/Deficit', code: '', name: '', amount: bs.unclosedAccumulatedSurplus },
        { section: 'Total Liabilities & Equity', code: '', name: '', amount: bs.totalLiabilitiesAndEquity },
        { section: 'Difference', code: '', name: bs.isBalanced ? 'Balanced' : 'UNBALANCED', amount: bs.difference },
      ];
      return { headers: ['Section', 'Code', 'Account', 'Amount'], keys: ['section', 'code', 'name', 'amount'], rows };
    }
    case 'account-statement': {
      const q = parseWithZod(
        listAccountTransactionsQuerySchema.extend({ financialAccountId: z.string().uuid() }),
        rawQuery,
      );
      const st = await getFinancialAccountStatement(q.financialAccountId, {
        from: q.from,
        to: q.to,
        page: 1,
        pageSize: 100,
      });
      return {
        headers: ['Date', 'Journal Ref', 'Source Type', 'Description', 'Reference', 'Inflow', 'Outflow', 'Signed Amount', 'Running Balance'],
        keys: ['transactionDate', 'journalEntryNumber', 'sourceType', 'description', 'externalReference', 'inflowAmount', 'outflowAmount', 'amount', 'runningBalance'],
        rows: st.items.map((i) => ({ ...i })),
      };
    }
    case 'fee-revenue': {
      const f = parseWithZod(feeRevenueReportQuerySchema, rawQuery);
      const fr = await getFeeRevenueReport(f);
      const rows: Array<Record<string, unknown>> = [
        ...fr.byCategory.map((c) => ({
          basis: 'posted_gl',
          category: c.categoryName,
          ledgerCode: c.ledgerCode,
          debit: c.debit,
          credit: c.credit,
          netRevenue: c.netRevenue,
        })),
        {
          basis: 'legacy_unposted_separate',
          category: 'Historical Unposted Invoices',
          ledgerCode: 'N/A',
          debit: '0.00',
          credit: fr.legacyUnpostedSeparate.netBilled,
          netRevenue: fr.legacyUnpostedSeparate.netBilled,
        },
      ];
      return {
        headers: ['Basis', 'Category', 'Ledger Code', 'Debit', 'Credit', 'Amount'],
        keys: ['basis', 'category', 'ledgerCode', 'debit', 'credit', 'netRevenue'],
        rows,
      };
    }
    case 'expense-report': {
      const f = parseWithZod(expenseReportQuerySchema, rawQuery);
      const er = await getExpenseReport(f);
      return {
        headers: ['Category', 'Ledger Code', 'Debit', 'Credit', 'Net Posted Expense'],
        keys: ['categoryName', 'ledgerCode', 'debit', 'credit', 'netExpense'],
        rows: er.byCategory.map((c) => ({ ...c })),
      };
    }
    case 'receivables-liabilities': {
      const f = parseWithZod(receivablesLiabilitiesQuerySchema, rawQuery);
      const rl = await getReceivablesAndLiabilitiesReport(f);
      return {
        headers: ['Item', 'GL Code', 'GL Posted Balance', 'Operational Sub-Ledger', 'Variance'],
        keys: ['item', 'code', 'glBalance', 'operationalBalance', 'variance'],
        rows: [
          {
            item: 'Student Accounts Receivable',
            code: '1100',
            glBalance: rl.glBalances.accountsReceivable1100,
            operationalBalance: rl.operationalComparisons.arGlPostedSubLedgerTotal,
            variance: rl.operationalComparisons.arVarianceVsGl1100,
          },
          {
            item: 'Unallocated Student Receipts',
            code: '2100',
            glBalance: rl.glBalances.unallocatedReceipts2100,
            operationalBalance: rl.operationalComparisons.unallocatedReceiptsSubLedger,
            variance: rl.operationalComparisons.unallocatedVarianceVsGl2100,
          },
          {
            item: 'Student Credit Wallet Liability',
            code: '2200',
            glBalance: rl.glBalances.studentCreditWallet2200,
            operationalBalance: rl.operationalComparisons.walletTransactionsSubLedger,
            variance: rl.operationalComparisons.walletVarianceVsGl2200,
          },
          {
            item: 'Refunds Payable (Approved)',
            code: '2300',
            glBalance: rl.glBalances.refundsPayable2300,
            operationalBalance: rl.operationalComparisons.refundsApprovedSubLedger,
            variance: rl.operationalComparisons.refundsApprovedVarianceVsGl2300,
          },
          {
            item: 'Reconciliation Variance',
            code: '5800',
            glBalance: rl.glBalances.reconciliationVariance5800,
            operationalBalance: 'N/A',
            variance: 'N/A',
          },
        ],
      };
    }
    case 'integrity-diagnostics': {
      const diag = await runFinancialIntegrityDiagnostics();
      return {
        headers: ['Severity', 'Code', 'Legacy Expected', 'Target Type', 'Reference', 'Explanation', 'Recommended Investigation'],
        keys: ['severity', 'code', 'isLegacyExpected', 'targetType', 'targetReference', 'explanation', 'recommendedInvestigation'],
        rows: diag.findings.map((f) => ({ ...f })),
      };
    }
  }
}

financeReportsRouter.get(
  '/reports/:report/export',
  requirePermission('reports.export'),
  requirePermission('finance.reports.read'),
  async (req, res) => {
    const { report } = parseWithZod(financeReportExportParamsSchema, req.params);
    const { headers, keys, rows } = await buildReportCsvDataset(report, req.query);
    const meta = getClientMeta(req);

    await withTransaction(async (client) => {
      await client.query(
        `INSERT INTO export_audit_logs (dataset, row_count, actor_user_id, ip_address)
         VALUES ($1, $2, $3, $4)`,
        [`finance-${report}`, rows.length, req.auth!.user.id, meta.ipAddress],
      );
      await writeAuditLog(client, {
        actorUserId: req.auth!.user.id,
        eventType: 'report_csv_exported',
        targetType: 'finance_report_export',
        targetId: report,
        severity: 'info',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { report, rowCount: rows.length },
      });
    });

    const dateStamp = new Date().toISOString().slice(0, 10);
    const filename = `school-monitor-${report}-${dateStamp}.csv`;
    const csv = buildCsv(headers, rows, keys);

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.status(200).send(csv);
  },
);
