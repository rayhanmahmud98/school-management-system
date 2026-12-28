import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_FISCAL_TIMEZONE,
  assertFiscalPeriodPostable,
  buildReversalLines,
  computeAccountBalanceFromTransactions,
  computeCanonicalPayloadHash,
  doDateRangesOverlap,
  evaluateApprovalDecision,
  generateFiscalYearPeriods,
  maskAccountNumber,
  normalizeNormalBalance,
  signedAccountTransactionAmount,
  validateJournalLines,
  type LedgerAccountPolicy,
} from './financeAccounting.ts';

test('generateFiscalYearPeriods produces 12 monthly periods from 1 July to 30 June (Asia/Dhaka)', () => {
  const periods = generateFiscalYearPeriods(2026);
  assert.equal(periods.length, 12);
  assert.equal(periods[0]!.code, '2026-07');
  assert.equal(periods[0]!.startDate, '2026-07-01');
  assert.equal(periods[0]!.endDate, '2026-07-31');
  assert.equal(periods[0]!.fiscalYearLabel, 'FY 2026-27');
  assert.equal(periods[0]!.periodNumber, 1);
  assert.equal(periods[0]!.timezone, DEFAULT_FISCAL_TIMEZONE);

  assert.equal(periods[11]!.code, '2027-06');
  assert.equal(periods[11]!.startDate, '2027-06-01');
  assert.equal(periods[11]!.endDate, '2027-06-30');
  assert.equal(periods[11]!.periodNumber, 12);

  // Verify no overlapping date ranges across the entire fiscal year.
  for (let i = 0; i < periods.length; i += 1) {
    for (let j = i + 1; j < periods.length; j += 1) {
      assert.equal(
        doDateRangesOverlap(
          periods[i]!.startDate,
          periods[i]!.endDate,
          periods[j]!.startDate,
          periods[j]!.endDate,
        ),
        false,
      );
    }
  }

  // Leap year check: FY 2027-28 includes Feb 29, 2028.
  const leapPeriods = generateFiscalYearPeriods(2027);
  const feb2028 = leapPeriods.find((p) => p.code === '2028-02');
  assert.equal(feb2028?.endDate, '2028-02-29');
});

test('assertFiscalPeriodPostable enforces open, soft_closed override, and closed lock', () => {
  assert.doesNotThrow(() => assertFiscalPeriodPostable('open', false, '2026-07'));
  assert.throws(
    () => assertFiscalPeriodPostable('soft_closed', false, '2026-07'),
    (err: { code?: string; statusCode?: number }) =>
      err.code === 'FISCAL_PERIOD_SOFT_CLOSED' && err.statusCode === 403,
  );
  assert.doesNotThrow(() => assertFiscalPeriodPostable('soft_closed', true, '2026-07'));
  assert.throws(
    () => assertFiscalPeriodPostable('closed', true, '2026-07'),
    (err: { code?: string; statusCode?: number }) =>
      err.code === 'FISCAL_PERIOD_CLOSED' && err.statusCode === 409,
  );
});

test('validateJournalLines enforces >=2 lines, exact BigInt balance, active accounts, and control account restriction', () => {
  const accounts = new Map<string, LedgerAccountPolicy>([
    ['a-cash', { id: 'a-cash', code: '1000', isActive: true, isControlAccount: true }],
    ['a-exp', { id: 'a-exp', code: '5000', isActive: true, isControlAccount: false }],
    ['a-eq', { id: 'a-eq', code: '3000', isActive: true, isControlAccount: false }],
    ['a-old', { id: 'a-old', code: '5999', isActive: false, isControlAccount: false }],
  ]);

  // Balanced non-control journal succeeds even with tricky floating-point values (0.10 + 0.20 = 0.30).
  const ok = validateJournalLines(
    [
      { ledgerAccountId: 'a-exp', debitAmount: '0.10', creditAmount: '0.00' },
      { ledgerAccountId: 'a-exp', debitAmount: '0.20', creditAmount: '0.00' },
      { ledgerAccountId: 'a-eq', debitAmount: '0.00', creditAmount: '0.30' },
    ],
    accounts,
  );
  assert.equal(ok.totalDebit, '0.30');
  assert.equal(ok.totalCredit, '0.30');

  // Unbalanced rejected.
  assert.throws(
    () =>
      validateJournalLines(
        [
          { ledgerAccountId: 'a-exp', debitAmount: '100.00', creditAmount: '0.00' },
          { ledgerAccountId: 'a-eq', debitAmount: '0.00', creditAmount: '99.99' },
        ],
        accounts,
      ),
    (err: { code?: string }) => err.code === 'UNBALANCED_JOURNAL',
  );

  // Single line rejected.
  assert.throws(
    () =>
      validateJournalLines(
        [{ ledgerAccountId: 'a-exp', debitAmount: '50.00', creditAmount: '0.00' }],
        accounts,
      ),
    (err: { code?: string }) => err.code === 'JOURNAL_TOO_FEW_LINES',
  );

  // Control account blocked without service authorization.
  assert.throws(
    () =>
      validateJournalLines(
        [
          { ledgerAccountId: 'a-cash', debitAmount: '500.00', creditAmount: '0.00' },
          { ledgerAccountId: 'a-eq', debitAmount: '0.00', creditAmount: '500.00' },
        ],
        accounts,
      ),
    (err: { code?: string }) => err.code === 'CONTROL_ACCOUNT_RESTRICTED',
  );

  // Control account permitted when service flag explicitly enabled.
  assert.doesNotThrow(() =>
    validateJournalLines(
      [
        { ledgerAccountId: 'a-cash', debitAmount: '500.00', creditAmount: '0.00' },
        { ledgerAccountId: 'a-eq', debitAmount: '0.00', creditAmount: '500.00' },
      ],
      accounts,
      { allowControlAccounts: true },
    ),
  );

  // Inactive account blocked.
  assert.throws(
    () =>
      validateJournalLines(
        [
          { ledgerAccountId: 'a-old', debitAmount: '10.00', creditAmount: '0.00' },
          { ledgerAccountId: 'a-eq', debitAmount: '0.00', creditAmount: '10.00' },
        ],
        accounts,
      ),
    (err: { code?: string }) => err.code === 'LEDGER_ACCOUNT_INACTIVE',
  );

  // Reversal flips debit and credit cleanly.
  const rev = buildReversalLines(ok.normalizedLines, 'Correction');
  assert.equal(rev[0]!.debitAmount, '0.00');
  assert.equal(rev[0]!.creditAmount, '0.10');
  assert.equal(rev[2]!.debitAmount, '0.30');
  assert.equal(rev[2]!.creditAmount, '0.00');
});

test('financial account signed transaction invariant avoids double-counting opening balance', () => {
  const opening = signedAccountTransactionAmount('inflow', '10000.00');
  const receipt = signedAccountTransactionAmount('inflow', '2500.50');
  const expense = signedAccountTransactionAmount('outflow', '1200.25');
  assert.equal(opening, '10000.00');
  assert.equal(receipt, '2500.50');
  assert.equal(expense, '-1200.25');

  const balance = computeAccountBalanceFromTransactions([opening, receipt, expense]);
  assert.equal(balance, '11300.25');
  assert.throws(() => signedAccountTransactionAmount('inflow', '0.00'));
  assert.throws(() => signedAccountTransactionAmount('outflow', '-10.00'));
});

test('maskAccountNumber hides raw account identifiers and preserves only trailing suffix', () => {
  assert.equal(maskAccountNumber('1234 5678 9012 3456'), '••••3456');
  assert.equal(maskAccountNumber('01711-009988'), '••••9988');
  assert.equal(maskAccountNumber('1234'), '••••34');
  assert.equal(maskAccountNumber('   '), null);
  assert.equal(maskAccountNumber(null), null);
});

test('evaluateApprovalDecision enforces strict maker/checker including admin self-approval block', () => {
  // Even admin cannot self-approve.
  assert.throws(
    () =>
      evaluateApprovalDecision({
        status: 'pending',
        requestedBy: 'user-1',
        actorUserId: 'user-1',
        actorRole: 'admin',
        actorPermissions: ['finance.approvals.decide'],
        requiredPermission: 'finance.approvals.decide',
        action: 'approve',
        reason: null,
      }),
    (err: { code?: string; statusCode?: number }) =>
      err.code === 'SELF_APPROVAL_FORBIDDEN' && err.statusCode === 403,
  );

  // Distinct user without permission is rejected.
  assert.throws(
    () =>
      evaluateApprovalDecision({
        status: 'pending',
        requestedBy: 'user-1',
        actorUserId: 'user-2',
        actorRole: 'accountant',
        actorPermissions: ['finance.approvals.request'],
        requiredPermission: 'finance.approvals.decide',
        action: 'approve',
        reason: null,
      }),
    (err: { code?: string; statusCode?: number }) =>
      err.code === 'FORBIDDEN' && err.statusCode === 403,
  );

  // Distinct checker rejecting without reason is blocked.
  assert.throws(
    () =>
      evaluateApprovalDecision({
        status: 'pending',
        requestedBy: 'user-1',
        actorUserId: 'user-2',
        actorRole: 'principal',
        actorPermissions: ['finance.approvals.decide'],
        requiredPermission: 'finance.approvals.decide',
        action: 'reject',
        reason: ' ',
      }),
    (err: { code?: string }) => err.code === 'REJECTION_REASON_REQUIRED',
  );

  // Distinct authorized checker succeeds.
  assert.doesNotThrow(() =>
    evaluateApprovalDecision({
      status: 'pending',
      requestedBy: 'user-1',
      actorUserId: 'user-2',
      actorRole: 'principal',
      actorPermissions: ['finance.approvals.decide'],
      requiredPermission: 'finance.approvals.decide',
      action: 'approve',
      reason: 'Verified supporting documents',
    }),
  );

  // Canonical hash is key-order independent.
  const h1 = computeCanonicalPayloadHash({ b: 2, a: { y: 1, x: 0 } });
  const h2 = computeCanonicalPayloadHash({ a: { x: 0, y: 1 }, b: 2 });
  assert.equal(h1, h2);
  assert.equal(h1.length, 64);

  // Normal balances match standard double-entry rules.
  assert.equal(normalizeNormalBalance('asset'), 'debit');
  assert.equal(normalizeNormalBalance('expense'), 'debit');
  assert.equal(normalizeNormalBalance('liability'), 'credit');
  assert.equal(normalizeNormalBalance('equity'), 'credit');
  assert.equal(normalizeNormalBalance('revenue'), 'credit');
});
