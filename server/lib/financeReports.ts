import type { AccountType } from '../../shared/schemas/finance.ts';
import { fromMinorUnits, toMinorUnits } from './money.ts';

export type NaturalBalanceSide = 'debit' | 'credit';

export function naturalBalanceSideForType(accountType: AccountType): NaturalBalanceSide {
  return accountType === 'asset' || accountType === 'expense' ? 'debit' : 'credit';
}

/**
 * Exact BigInt natural balance calculation:
 * - Debit-normal accounts (asset, expense): debit - credit
 * - Credit-normal accounts (liability, equity, revenue): credit - debit
 */
export function computeNaturalBalanceMinor(
  normalBalance: NaturalBalanceSide,
  debitMinor: bigint,
  creditMinor: bigint,
): bigint {
  return normalBalance === 'debit' ? debitMinor - creditMinor : creditMinor - debitMinor;
}

/**
 * Splits a signed debit-minus-credit balance into trial balance debit/credit columns.
 */
export function splitSignedNetIntoDrCr(netDebitMinusCreditMinor: bigint): {
  debitMinor: bigint;
  creditMinor: bigint;
} {
  if (netDebitMinusCreditMinor >= 0n) {
    return { debitMinor: netDebitMinusCreditMinor, creditMinor: 0n };
  }
  return { debitMinor: 0n, creditMinor: -netDebitMinusCreditMinor };
}

export interface TrialBalanceAggregateInput {
  id: string;
  code: string;
  name: string;
  accountType: AccountType;
  normalBalance: NaturalBalanceSide;
  openingDebit: string;
  openingCredit: string;
  periodDebit: string;
  periodCredit: string;
}

export interface TrialBalanceRowOutput {
  id: string;
  code: string;
  name: string;
  accountType: AccountType;
  normalBalance: NaturalBalanceSide;
  openingDebit: string;
  openingCredit: string;
  periodDebit: string;
  periodCredit: string;
  closingDebit: string;
  closingCredit: string;
  // Backwards-compatible aliases (closing totals)
  totalDebit: string;
  totalCredit: string;
  netBalance: string;
}

export function computeTrialBalanceReport(rows: ReadonlyArray<TrialBalanceAggregateInput>) {
  let totalOpeningDebitMinor = 0n;
  let totalOpeningCreditMinor = 0n;
  let totalPeriodDebitMinor = 0n;
  let totalPeriodCreditMinor = 0n;
  let totalClosingDebitMinor = 0n;
  let totalClosingCreditMinor = 0n;
  let rawClosingDebitMinor = 0n;
  let rawClosingCreditMinor = 0n;

  const accounts: TrialBalanceRowOutput[] = rows.map((r) => {
    const openDr = toMinorUnits(r.openingDebit);
    const openCr = toMinorUnits(r.openingCredit);
    const perDr = toMinorUnits(r.periodDebit);
    const perCr = toMinorUnits(r.periodCredit);

    const openSplit = splitSignedNetIntoDrCr(openDr - openCr);
    const closeNetDrCr = openDr - openCr + (perDr - perCr);
    const closeSplit = splitSignedNetIntoDrCr(closeNetDrCr);

    const cumDr = openDr + perDr;
    const cumCr = openCr + perCr;
    const natClose = computeNaturalBalanceMinor(r.normalBalance, cumDr, cumCr);

    totalOpeningDebitMinor += openSplit.debitMinor;
    totalOpeningCreditMinor += openSplit.creditMinor;
    totalPeriodDebitMinor += perDr;
    totalPeriodCreditMinor += perCr;
    totalClosingDebitMinor += closeSplit.debitMinor;
    totalClosingCreditMinor += closeSplit.creditMinor;
    rawClosingDebitMinor += cumDr;
    rawClosingCreditMinor += cumCr;

    return {
      id: r.id,
      code: r.code,
      name: r.name,
      accountType: r.accountType,
      normalBalance: r.normalBalance,
      openingDebit: fromMinorUnits(openSplit.debitMinor),
      openingCredit: fromMinorUnits(openSplit.creditMinor),
      periodDebit: fromMinorUnits(perDr),
      periodCredit: fromMinorUnits(perCr),
      closingDebit: fromMinorUnits(closeSplit.debitMinor),
      closingCredit: fromMinorUnits(closeSplit.creditMinor),
      totalDebit: fromMinorUnits(cumDr),
      totalCredit: fromMinorUnits(cumCr),
      netBalance: fromMinorUnits(natClose),
    };
  });

  const openingDifferenceMinor = totalOpeningDebitMinor - totalOpeningCreditMinor;
  const periodDifferenceMinor = totalPeriodDebitMinor - totalPeriodCreditMinor;
  const closingDifferenceMinor = totalClosingDebitMinor - totalClosingCreditMinor;
  const isBalanced =
    openingDifferenceMinor === 0n &&
    periodDifferenceMinor === 0n &&
    closingDifferenceMinor === 0n &&
    rawClosingDebitMinor === rawClosingCreditMinor;

  return {
    accounts,
    totalOpeningDebits: fromMinorUnits(totalOpeningDebitMinor),
    totalOpeningCredits: fromMinorUnits(totalOpeningCreditMinor),
    totalPeriodDebits: fromMinorUnits(totalPeriodDebitMinor),
    totalPeriodCredits: fromMinorUnits(totalPeriodCreditMinor),
    totalClosingDebits: fromMinorUnits(totalClosingDebitMinor),
    totalClosingCredits: fromMinorUnits(totalClosingCreditMinor),
    totalDebits: fromMinorUnits(rawClosingDebitMinor),
    totalCredits: fromMinorUnits(rawClosingCreditMinor),
    openingDifference: fromMinorUnits(openingDifferenceMinor),
    periodDifference: fromMinorUnits(periodDifferenceMinor),
    closingDifference: fromMinorUnits(closingDifferenceMinor),
    isBalanced,
  };
}

export interface GeneralLedgerLineInput {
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
  createdAt: string;
}

export interface GeneralLedgerLineOutput extends GeneralLedgerLineInput {
  runningBalance: string;
}

export function computeGeneralLedgerRunningLines(
  openingBalanceMinor: bigint,
  normalBalance: NaturalBalanceSide,
  lines: ReadonlyArray<GeneralLedgerLineInput>,
): { items: GeneralLedgerLineOutput[]; closingBalance: string } {
  let running = openingBalanceMinor;
  const items = lines.map((line) => {
    const dr = toMinorUnits(line.debitAmount);
    const cr = toMinorUnits(line.creditAmount);
    running += computeNaturalBalanceMinor(normalBalance, dr, cr);
    return {
      ...line,
      runningBalance: fromMinorUnits(running),
    };
  });
  return {
    items,
    closingBalance: fromMinorUnits(running),
  };
}

export interface AccountBalanceRowInput {
  id: string;
  code: string;
  name: string;
  accountType: AccountType;
  normalBalance: NaturalBalanceSide;
  totalDebit: string;
  totalCredit: string;
}

export interface StatementAccountLine {
  id: string;
  code: string;
  name: string;
  accountType: AccountType;
  totalDebit: string;
  totalCredit: string;
  amount: string;
}

/**
 * Accrual-basis Income & Expenditure Statement from posted GL revenue & expense lines only.
 * Strictly excludes asset, liability, and equity accounts.
 */
export function computeIncomeExpenditureStatement(
  rows: ReadonlyArray<AccountBalanceRowInput>,
) {
  const income: StatementAccountLine[] = [];
  const expenditure: StatementAccountLine[] = [];
  let totalIncomeMinor = 0n;
  let totalExpenditureMinor = 0n;

  for (const r of rows) {
    if (r.accountType !== 'revenue' && r.accountType !== 'expense') continue;
    const dr = toMinorUnits(r.totalDebit);
    const cr = toMinorUnits(r.totalCredit);

    if (r.accountType === 'revenue') {
      // Revenue natural balance is credit - debit (reversals debit revenue, lowering total cleanly).
      const net = cr - dr;
      totalIncomeMinor += net;
      income.push({
        id: r.id,
        code: r.code,
        name: r.name,
        accountType: r.accountType,
        totalDebit: fromMinorUnits(dr),
        totalCredit: fromMinorUnits(cr),
        amount: fromMinorUnits(net),
      });
    } else {
      // Expense natural balance is debit - credit (reversals credit expense, lowering total cleanly).
      const net = dr - cr;
      totalExpenditureMinor += net;
      expenditure.push({
        id: r.id,
        code: r.code,
        name: r.name,
        accountType: r.accountType,
        totalDebit: fromMinorUnits(dr),
        totalCredit: fromMinorUnits(cr),
        amount: fromMinorUnits(net),
      });
    }
  }

  const surplusOrDeficitMinor = totalIncomeMinor - totalExpenditureMinor;
  return {
    income,
    expenditure,
    totalIncome: fromMinorUnits(totalIncomeMinor),
    totalExpenditure: fromMinorUnits(totalExpenditureMinor),
    surplusOrDeficit: fromMinorUnits(surplusOrDeficitMinor),
    isSurplus: surplusOrDeficitMinor >= 0n,
  };
}

/**
 * Balance Sheet computed strictly from posted GL balances as of cutoff date.
 * Never fabricates opening equity or plugs variances.
 * Unclosed accumulated surplus/deficit (revenue - expense) is explicitly broken out under Equity
 * so users can verify both raw Equity and Assets = Liabilities + Equity + Accumulated Surplus/Deficit.
 */
export function computeBalanceSheetStatement(
  rows: ReadonlyArray<AccountBalanceRowInput>,
) {
  const assets: StatementAccountLine[] = [];
  const liabilities: StatementAccountLine[] = [];
  const equity: StatementAccountLine[] = [];

  let totalAssetsMinor = 0n;
  let totalLiabilitiesMinor = 0n;
  let totalEquityOnlyMinor = 0n;
  let totalRevenueMinor = 0n;
  let totalExpenseMinor = 0n;

  for (const r of rows) {
    const dr = toMinorUnits(r.totalDebit);
    const cr = toMinorUnits(r.totalCredit);

    if (r.accountType === 'asset') {
      const amt = dr - cr;
      totalAssetsMinor += amt;
      assets.push({
        id: r.id,
        code: r.code,
        name: r.name,
        accountType: r.accountType,
        totalDebit: fromMinorUnits(dr),
        totalCredit: fromMinorUnits(cr),
        amount: fromMinorUnits(amt),
      });
    } else if (r.accountType === 'liability') {
      const amt = cr - dr;
      totalLiabilitiesMinor += amt;
      liabilities.push({
        id: r.id,
        code: r.code,
        name: r.name,
        accountType: r.accountType,
        totalDebit: fromMinorUnits(dr),
        totalCredit: fromMinorUnits(cr),
        amount: fromMinorUnits(amt),
      });
    } else if (r.accountType === 'equity') {
      const amt = cr - dr;
      totalEquityOnlyMinor += amt;
      equity.push({
        id: r.id,
        code: r.code,
        name: r.name,
        accountType: r.accountType,
        totalDebit: fromMinorUnits(dr),
        totalCredit: fromMinorUnits(cr),
        amount: fromMinorUnits(amt),
      });
    } else if (r.accountType === 'revenue') {
      totalRevenueMinor += cr - dr;
    } else if (r.accountType === 'expense') {
      totalExpenseMinor += dr - cr;
    }
  }

  const unclosedSurplusMinor = totalRevenueMinor - totalExpenseMinor;
  const totalEquityIncludingSurplusMinor = totalEquityOnlyMinor + unclosedSurplusMinor;
  const totalLiabilitiesAndEquityMinor = totalLiabilitiesMinor + totalEquityIncludingSurplusMinor;
  const differenceMinor = totalAssetsMinor - totalLiabilitiesAndEquityMinor;

  return {
    assets,
    liabilities,
    equity,
    totalAssets: fromMinorUnits(totalAssetsMinor),
    totalLiabilities: fromMinorUnits(totalLiabilitiesMinor),
    totalEquityOnly: fromMinorUnits(totalEquityOnlyMinor),
    unclosedAccumulatedSurplus: fromMinorUnits(unclosedSurplusMinor),
    totalEquity: fromMinorUnits(totalEquityIncludingSurplusMinor),
    totalLiabilitiesAndEquity: fromMinorUnits(totalLiabilitiesAndEquityMinor),
    difference: fromMinorUnits(differenceMinor),
    isBalanced: differenceMinor === 0n,
  };
}

export type AgingBucketKey = 'current' | 'days_1_30' | 'days_31_60' | 'days_61_90' | 'days_90_plus';

export function computeAgingBucket(dueDate: string, asOfDate: string): AgingBucketKey {
  const due = Date.parse(`${dueDate.slice(0, 10)}T00:00:00Z`);
  const asOf = Date.parse(`${asOfDate.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(due) || !Number.isFinite(asOf)) return 'current';
  const daysPastDue = Math.floor((asOf - due) / 86_400_000);
  if (daysPastDue <= 0) return 'current';
  if (daysPastDue <= 30) return 'days_1_30';
  if (daysPastDue <= 60) return 'days_31_60';
  if (daysPastDue <= 90) return 'days_61_90';
  return 'days_90_plus';
}

export interface AgingSummaryBuckets {
  current: string;
  days_1_30: string;
  days_31_60: string;
  days_61_90: string;
  days_90_plus: string;
  total: string;
  invoiceCount: number;
}

export function aggregateReceivablesAging(
  invoices: ReadonlyArray<{ dueDate: string; balanceAmount: string }>,
  asOfDate: string,
): AgingSummaryBuckets {
  const sums: Record<AgingBucketKey, bigint> = {
    current: 0n,
    days_1_30: 0n,
    days_31_60: 0n,
    days_61_90: 0n,
    days_90_plus: 0n,
  };
  let totalMinor = 0n;
  let count = 0;

  for (const inv of invoices) {
    const bal = toMinorUnits(inv.balanceAmount);
    if (bal <= 0n) continue;
    const bucket = computeAgingBucket(inv.dueDate, asOfDate);
    sums[bucket] += bal;
    totalMinor += bal;
    count += 1;
  }

  return {
    current: fromMinorUnits(sums.current),
    days_1_30: fromMinorUnits(sums.days_1_30),
    days_31_60: fromMinorUnits(sums.days_31_60),
    days_61_90: fromMinorUnits(sums.days_61_90),
    days_90_plus: fromMinorUnits(sums.days_90_plus),
    total: fromMinorUnits(totalMinor),
    invoiceCount: count,
  };
}

export type DiagnosticSeverity = 'info' | 'warning' | 'critical';

export interface DiagnosticFinding {
  id: string;
  code: string;
  severity: DiagnosticSeverity;
  isLegacyExpected: boolean;
  targetType: string;
  targetReference: string;
  explanation: string;
  recommendedInvestigation: string;
}

export function summarizeDiagnosticFindings(findings: ReadonlyArray<DiagnosticFinding>) {
  let criticalCount = 0;
  let warningCount = 0;
  let infoCount = 0;
  let legacyExpectedCount = 0;
  for (const f of findings) {
    if (f.severity === 'critical') criticalCount += 1;
    else if (f.severity === 'warning') warningCount += 1;
    else infoCount += 1;
    if (f.isLegacyExpected) legacyExpectedCount += 1;
  }
  return {
    totalFindings: findings.length,
    criticalCount,
    warningCount,
    infoCount,
    legacyExpectedCount,
    isHealthy: criticalCount === 0,
  };
}
