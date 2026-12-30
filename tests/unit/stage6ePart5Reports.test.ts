import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AuthenticatedUser } from '../../shared/schemas/auth.ts';
import { buildCsv, formatCsvCell } from '../../server/lib/csvExport.ts';
import {
  aggregateReceivablesAging,
  computeAgingBucket,
  computeBalanceSheetStatement,
  computeGeneralLedgerRunningLines,
  computeIncomeExpenditureStatement,
  computeNaturalBalanceMinor,
  computeTrialBalanceReport,
  naturalBalanceSideForType,
  splitSignedNetIntoDrCr,
  summarizeDiagnosticFindings,
} from '../../server/lib/financeReports.ts';
import { FinanceView } from '../../src/components/finance/FinanceView.tsx';

function makeUser(role: AuthenticatedUser['role'], permissions: string[]): AuthenticatedUser {
  return {
    id: `u-${role}`,
    email: `${role}@school.test`,
    fullName: `${role} User`,
    role,
    status: 'active',
    permissions,
    isMfaEnabled: false,
  } as AuthenticatedUser;
}

describe('Stage 6E Part 5 — Pure Financial Report Calculations', () => {
  it('computes natural balance side and exact BigInt natural balances', () => {
    assert.equal(naturalBalanceSideForType('asset'), 'debit');
    assert.equal(naturalBalanceSideForType('expense'), 'debit');
    assert.equal(naturalBalanceSideForType('liability'), 'credit');
    assert.equal(naturalBalanceSideForType('equity'), 'credit');
    assert.equal(naturalBalanceSideForType('revenue'), 'credit');

    assert.equal(computeNaturalBalanceMinor('debit', 15000n, 3000n), 12000n);
    assert.equal(computeNaturalBalanceMinor('credit', 2000n, 15000n), 13000n);
    assert.deepEqual(splitSignedNetIntoDrCr(500n), { debitMinor: 500n, creditMinor: 0n });
    assert.deepEqual(splitSignedNetIntoDrCr(-750n), { debitMinor: 0n, creditMinor: 750n });
  });

  it('computes balanced Trial Balance with opening, period, and closing Dr/Cr', () => {
    const tb = computeTrialBalanceReport([
      {
        id: '1',
        code: '1010',
        name: 'Bank',
        accountType: 'asset',
        normalBalance: 'debit',
        openingDebit: '1000.00',
        openingCredit: '0.00',
        periodDebit: '500.00',
        periodCredit: '200.00',
      },
      {
        id: '2',
        code: '4000',
        name: 'Fee Revenue',
        accountType: 'revenue',
        normalBalance: 'credit',
        openingDebit: '0.00',
        openingCredit: '1000.00',
        periodDebit: '0.00',
        periodCredit: '500.00',
      },
      {
        id: '3',
        code: '5000',
        name: 'Operating Expenses',
        accountType: 'expense',
        normalBalance: 'debit',
        openingDebit: '0.00',
        openingCredit: '0.00',
        periodDebit: '200.00',
        periodCredit: '0.00',
      },
    ]);

    assert.equal(tb.isBalanced, true);
    assert.equal(tb.totalOpeningDebits, '1000.00');
    assert.equal(tb.totalOpeningCredits, '1000.00');
    assert.equal(tb.totalPeriodDebits, '700.00');
    assert.equal(tb.totalPeriodCredits, '700.00');
    assert.equal(tb.totalClosingDebits, '1500.00');
    assert.equal(tb.totalClosingCredits, '1500.00');
    assert.equal(tb.closingDifference, '0.00');
  });

  it('detects imbalanced Trial Balance without hiding or plugging the difference', () => {
    const tb = computeTrialBalanceReport([
      {
        id: '1',
        code: '1010',
        name: 'Bank',
        accountType: 'asset',
        normalBalance: 'debit',
        openingDebit: '0.00',
        openingCredit: '0.00',
        periodDebit: '100.00',
        periodCredit: '0.00',
      },
      {
        id: '2',
        code: '4000',
        name: 'Fee Revenue',
        accountType: 'revenue',
        normalBalance: 'credit',
        openingDebit: '0.00',
        openingCredit: '0.00',
        periodDebit: '0.00',
        periodCredit: '99.50',
      },
    ]);
    assert.equal(tb.isBalanced, false);
    assert.equal(tb.closingDifference, '0.50');
    assert.equal(tb.periodDifference, '0.50');
  });

  it('computes General Ledger running balances accurately across normal postings and reversals', () => {
    const res = computeGeneralLedgerRunningLines(100000n, 'debit', [
      {
        id: 'l1',
        journalEntryId: 'j1',
        entryNumber: 'JE-1',
        entryDate: '2026-07-02',
        sourceType: 'payment',
        sourceId: 's1',
        lineNumber: 1,
        description: 'Fee received',
        memo: null,
        debitAmount: '250.25',
        creditAmount: '0.00',
        createdAt: '2026-07-02T00:00:00Z',
      },
      {
        id: 'l2',
        journalEntryId: 'j2',
        entryNumber: 'JE-2',
        entryDate: '2026-07-03',
        sourceType: 'manual_reversal',
        sourceId: 's1',
        lineNumber: 1,
        description: 'Payment reversal',
        memo: 'NSF',
        debitAmount: '0.00',
        creditAmount: '250.25',
        createdAt: '2026-07-03T00:00:00Z',
      },
    ]);
    assert.equal(res.items[0]!.runningBalance, '1250.25');
    assert.equal(res.items[1]!.runningBalance, '1000.00');
    assert.equal(res.closingBalance, '1000.00');
  });

  it('computes accrual Income & Expenditure strictly excluding balance-sheet accounts', () => {
    const ie = computeIncomeExpenditureStatement([
      { id: '1', code: '1010', name: 'Bank', accountType: 'asset', normalBalance: 'debit', totalDebit: '5000.00', totalCredit: '0.00' },
      { id: '2', code: '2200', name: 'Wallet', accountType: 'liability', normalBalance: 'credit', totalDebit: '0.00', totalCredit: '500.00' },
      { id: '3', code: '3000', name: 'Equity', accountType: 'equity', normalBalance: 'credit', totalDebit: '0.00', totalCredit: '1000.00' },
      { id: '4', code: '4010', name: 'Tuition', accountType: 'revenue', normalBalance: 'credit', totalDebit: '100.00', totalCredit: '2100.00' },
      { id: '5', code: '5010', name: 'Utilities', accountType: 'expense', normalBalance: 'debit', totalDebit: '850.50', totalCredit: '50.50' },
    ]);
    assert.equal(ie.income.length, 1);
    assert.equal(ie.expenditure.length, 1);
    assert.equal(ie.totalIncome, '2000.00');
    assert.equal(ie.totalExpenditure, '800.00');
    assert.equal(ie.surplusOrDeficit, '1200.00');
    assert.equal(ie.isSurplus, true);
  });

  it('computes Balance Sheet with unclosed surplus separate from equity and flags imbalance', () => {
    const balanced = computeBalanceSheetStatement([
      { id: '1', code: '1010', name: 'Bank', accountType: 'asset', normalBalance: 'debit', totalDebit: '1500.00', totalCredit: '200.00' },
      { id: '2', code: '1100', name: 'Student AR', accountType: 'asset', normalBalance: 'debit', totalDebit: '400.00', totalCredit: '0.00' },
      { id: '3', code: '2200', name: 'Wallet', accountType: 'liability', normalBalance: 'credit', totalDebit: '0.00', totalCredit: '300.00' },
      { id: '4', code: '3000', name: 'Opening Equity', accountType: 'equity', normalBalance: 'credit', totalDebit: '0.00', totalCredit: '1000.00' },
      { id: '5', code: '4010', name: 'Tuition', accountType: 'revenue', normalBalance: 'credit', totalDebit: '0.00', totalCredit: '600.00' },
      { id: '6', code: '5010', name: 'Supplies', accountType: 'expense', normalBalance: 'debit', totalDebit: '200.00', totalCredit: '0.00' },
    ]);
    assert.equal(balanced.totalAssets, '1700.00');
    assert.equal(balanced.totalLiabilities, '300.00');
    assert.equal(balanced.totalEquityOnly, '1000.00');
    assert.equal(balanced.unclosedAccumulatedSurplus, '400.00');
    assert.equal(balanced.totalEquity, '1400.00');
    assert.equal(balanced.totalLiabilitiesAndEquity, '1700.00');
    assert.equal(balanced.difference, '0.00');
    assert.equal(balanced.isBalanced, true);

    const unbalanced = computeBalanceSheetStatement([
      { id: '1', code: '1010', name: 'Bank', accountType: 'asset', normalBalance: 'debit', totalDebit: '100.00', totalCredit: '0.00' },
    ]);
    assert.equal(unbalanced.isBalanced, false);
    assert.equal(unbalanced.totalEquityOnly, '0.00'); // never fabricates opening equity
    assert.equal(unbalanced.difference, '100.00');
  });

  it('buckets receivables aging accurately by due date', () => {
    assert.equal(computeAgingBucket('2026-12-30', '2026-12-30'), 'current');
    assert.equal(computeAgingBucket('2026-12-20', '2026-12-30'), 'days_1_30');
    assert.equal(computeAgingBucket('2026-11-20', '2026-12-30'), 'days_31_60');
    assert.equal(computeAgingBucket('2026-10-20', '2026-12-30'), 'days_61_90');
    assert.equal(computeAgingBucket('2026-09-01', '2026-12-30'), 'days_90_plus');

    const aging = aggregateReceivablesAging(
      [
        { dueDate: '2026-12-31', balanceAmount: '100.00' },
        { dueDate: '2026-12-15', balanceAmount: '200.00' },
        { dueDate: '2026-09-01', balanceAmount: '50.50' },
        { dueDate: '2026-09-01', balanceAmount: '0.00' },
      ],
      '2026-12-30',
    );
    assert.equal(aging.current, '100.00');
    assert.equal(aging.days_1_30, '200.00');
    assert.equal(aging.days_90_plus, '50.50');
    assert.equal(aging.total, '350.50');
    assert.equal(aging.invoiceCount, 3);
  });

  it('summarizes integrity diagnostics separating expected legacy info from critical defects', () => {
    const legacyOnly = summarizeDiagnosticFindings([
      {
        id: 'leg-1',
        code: 'LEGACY_UNPOSTED_ISOLATED',
        severity: 'info',
        isLegacyExpected: true,
        targetType: 'cutover_scope',
        targetReference: 'legacy_unposted',
        explanation: 'Expected pre-cutover rows.',
        recommendedInvestigation: 'None.',
      },
    ]);
    assert.equal(legacyOnly.isHealthy, true);
    assert.equal(legacyOnly.criticalCount, 0);
    assert.equal(legacyOnly.legacyExpectedCount, 1);

    const withCritical = summarizeDiagnosticFindings([
      {
        id: 'crit-1',
        code: 'WALLET_GL_MISMATCH',
        severity: 'critical',
        isLegacyExpected: false,
        targetType: 'ledger_account',
        targetReference: '2200',
        explanation: 'Drift',
        recommendedInvestigation: 'Check 2200',
      },
    ]);
    assert.equal(withCritical.isHealthy, false);
    assert.equal(withCritical.criticalCount, 1);
  });
});

describe('Stage 6E Part 5 — CSV Export Formula Neutralization (CWE-1236)', () => {
  it('prefixes dangerous spreadsheet formula starters with single quote and quotes RFC4180 fields', () => {
    assert.equal(formatCsvCell('=SUM(A1:A2)'), "'=SUM(A1:A2)");
    assert.equal(formatCsvCell('+cmd|"/C calc"!A0'), '"\'+cmd|""/C calc""!A0"');
    assert.equal(formatCsvCell('-100'), "'-100");
    assert.equal(formatCsvCell('@HYPERLINK("x")'), '"\'@HYPERLINK(""x"")"');
    assert.equal(formatCsvCell('hello, world'), '"hello, world"');
    assert.equal(formatCsvCell('normal'), 'normal');

    const csv = buildCsv(['Name', 'Amt'], [{ name: '=EVIL()', amt: '12.34' }], ['name', 'amt']);
    assert.equal(csv, "Name,Amt\r\n'=EVIL(),12.34");
  });
});

describe('Stage 6E Part 5 — Backend SQL Isolation, Parameterization & RBAC Contracts', () => {
  it('isolates legacy_unposted in overview/summary/executive reports and queries GL from journal_entry_lines', () => {
    const acctRepo = fs.readFileSync(path.resolve('server/repositories/accountingRepository.ts'), 'utf8');
    const finRepo = fs.readFileSync(path.resolve('server/repositories/financeRepository.ts'), 'utf8');
    const repRoutes = fs.readFileSync(path.resolve('server/routes/reports.routes.ts'), 'utf8');

    assert.match(acctRepo, /accounting_status = 'legacy_unposted'/);
    assert.match(acctRepo, /glControlBalances/);
    assert.match(acctRepo, /glPostedInvoices/);
    assert.match(finRepo, /glPostedSeparateSummary/);
    assert.match(finRepo, /accounting_status = 'legacy_unposted'/);
    assert.match(repRoutes, /financeAccountingBasis:\s*'legacy_unposted'/);
    assert.match(repRoutes, /financeGlPosted/);
  });

  it('uses parameterized SQL and valid source_type expense_payment in financeReportingService', () => {
    const svc = fs.readFileSync(path.resolve('server/services/financeReportingService.ts'), 'utf8');
    assert.match(svc, /'expense_payment'/);
    assert.doesNotMatch(svc, /source_type IN \('expense',/);
    assert.doesNotMatch(svc, /effectiveFrom\.replace/);
    assert.doesNotMatch(svc, /effectiveTo\.replace/);
    assert.doesNotMatch(svc, /financialAccountId\.replace/);
    assert.match(svc, /readOnly:\s*true/);
    assert.match(svc, /autoRepairPerformed:\s*false/);
  });

  it('blocks student/parent and requires dual permission on CSV exports in financeReports.routes.ts', () => {
    const routes = fs.readFileSync(path.resolve('server/routes/financeReports.routes.ts'), 'utf8');
    assert.match(routes, /req\.auth\?\.role === 'student' \|\| req\.auth\?\.role === 'parent'/);
    assert.match(routes, /requirePermission\('reports\.export'\)/);
    assert.match(routes, /requirePermission\('finance\.reports\.read'\)/);
    assert.match(routes, /export_audit_logs/);
    assert.match(routes, /buildCsv/);
  });
});

describe('Stage 6E Part 5 — FinanceView Permission Gating (SSR)', () => {
  it('shows Financial reports and Legacy unposted reports tabs to finance report readers', () => {
    const html = renderToStaticMarkup(
      React.createElement(FinanceView, {
        currentUser: makeUser('accountant', ['finance.reports.read', 'reports.export']),
      }),
    );
    assert.match(html, /Financial reports/);
    assert.match(html, /Legacy unposted reports/);
  });

  it('hides internal Financial reports and Legacy unposted reports tabs from student and parent roles', () => {
    for (const role of ['student', 'parent'] as const) {
      const html = renderToStaticMarkup(
        React.createElement(FinanceView, {
          currentUser: makeUser(role, ['finance.reports.read', 'reports.export']),
        }),
      );
      assert.doesNotMatch(html, /Financial reports/);
      assert.doesNotMatch(html, /Legacy unposted reports/);
    }
  });
});
