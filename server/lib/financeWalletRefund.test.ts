import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  applyWalletToInvoiceSchema,
  createRefundRequestSchema,
  decideRefundSchema,
  executeRefundSchema,
  freezeWalletSchema,
  listRefundsQuerySchema,
  rejectRefundSchema,
  requestWalletAdjustmentSchema,
  requestWalletTxReversalSchema,
  unfreezeWalletSchema,
} from '../../shared/schemas/finance.ts';
import {
  evaluateApprovalDecision,
  validateJournalLines,
  type LedgerAccountPolicy,
} from './financeAccounting.ts';
import {
  REFUND_SYSTEM_LEDGER_CODES,
  assertWalletCanDebit,
  buildRefundAccrualJournalLines,
  buildRefundPayoutJournalLines,
  buildRefundSequenceKey,
  buildWalletApplicationJournalLines,
  buildWalletManualAdjustmentJournalLines,
  buildWaiverJournalLines,
  computePaymentRefundDispositionSummary,
  computeRefundSourceAvailability,
  computeWalletBalanceFromTransactions,
  formatRefundNumber,
  hasPart5Permission,
  validateWalletInvoiceApplication,
  type FinancePart5Action,
} from './financeWalletRefund.ts';

const STUDENT_A = '11111111-1111-4111-8111-111111111111';
const STUDENT_B = '22222222-2222-4222-8222-222222222222';
const PAYMENT_ID = '33333333-3333-4333-8333-333333333333';
const INVOICE_ID = '44444444-4444-4444-8444-444444444444';
const LEDGER_AR = '55555555-5555-4555-8555-555555555555';
const LEDGER_UNALLOC = '66666666-6666-4666-8666-666666666666';
const LEDGER_WALLET = '77777777-7777-4777-8777-777777777777';
const LEDGER_REFUNDS_PAYABLE = '88888888-8888-4888-8888-888888888888';
const LEDGER_WAIVER = '99999999-9999-4999-8999-999999999999';
const LEDGER_CASH = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const LEDGER_COUNTERPART = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const FIN_ACCOUNT_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const USER_MAKER = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const USER_CHECKER = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

const TEST_ACCOUNT_MAP = new Map<string, LedgerAccountPolicy>([
  [LEDGER_AR, { id: LEDGER_AR, code: '1100', isActive: true, isControlAccount: true }],
  [LEDGER_UNALLOC, { id: LEDGER_UNALLOC, code: '2100', isActive: true, isControlAccount: true }],
  [LEDGER_WALLET, { id: LEDGER_WALLET, code: '2200', isActive: true, isControlAccount: true }],
  [
    LEDGER_REFUNDS_PAYABLE,
    { id: LEDGER_REFUNDS_PAYABLE, code: '2300', isActive: true, isControlAccount: true },
  ],
  [LEDGER_WAIVER, { id: LEDGER_WAIVER, code: '5900', isActive: true, isControlAccount: false }],
  [LEDGER_CASH, { id: LEDGER_CASH, code: '1010', isActive: true, isControlAccount: false }],
  [
    LEDGER_COUNTERPART,
    { id: LEDGER_COUNTERPART, code: '5800', isActive: true, isControlAccount: false },
  ],
]);

function checkBalanced(lines: Parameters<typeof validateJournalLines>[0]) {
  return validateJournalLines(lines, TEST_ACCOUNT_MAP, { allowControlAccounts: true });
}

describe('Stage 6C Part 5 — Wallet Balance Derivation & Debit Guards', () => {
  it('derives authoritative balance strictly from signed immutable transactions', () => {
    assert.equal(computeWalletBalanceFromTransactions([]), '0.00');
    assert.equal(
      computeWalletBalanceFromTransactions(['1500.25', '250.50', '-400.75', '-350.00']),
      '1000.00',
    );
    assert.equal(computeWalletBalanceFromTransactions(['10.10', '20.20', '-30.30']), '0.00');
  });

  it('rejects debit when wallet is frozen, closed, zero/negative amount, or insufficient balance', () => {
    assert.throws(
      () =>
        assertWalletCanDebit({
          walletStatus: 'frozen',
          derivedBalance: '500.00',
          debitMagnitude: '100.00',
        }),
      (err: unknown) =>
        (err as { code?: string; status?: number }).code === 'WALLET_FROZEN' &&
        (err as { statusCode?: number }).statusCode === 409,
    );

    assert.throws(
      () =>
        assertWalletCanDebit({
          walletStatus: 'closed',
          derivedBalance: '500.00',
          debitMagnitude: '100.00',
        }),
      (err: unknown) => (err as { code?: string }).code === 'WALLET_CLOSED',
    );

    assert.throws(
      () =>
        assertWalletCanDebit({
          walletStatus: 'active',
          derivedBalance: '100.00',
          debitMagnitude: '0.00',
        }),
      (err: unknown) => (err as { code?: string }).code === 'INVALID_AMOUNT',
    );

    assert.throws(
      () =>
        assertWalletCanDebit({
          walletStatus: 'active',
          derivedBalance: '100.00',
          debitMagnitude: '100.01',
        }),
      (err: unknown) => (err as { code?: string }).code === 'INSUFFICIENT_WALLET_BALANCE',
    );

    const ok = assertWalletCanDebit({
      walletStatus: 'active',
      derivedBalance: '250.00',
      debitMagnitude: '75.50',
    });
    assert.equal(ok.nextBalance, '174.50');
  });
});

describe('Stage 6C Part 5 — Wallet Application to Invoices', () => {
  it('blocks cross-student, cancelled, paid, legacy non-GL, and over-balance applications', () => {
    assert.throws(
      () =>
        validateWalletInvoiceApplication({
          walletStudentId: STUDENT_A,
          walletStatus: 'active',
          walletBalance: '500.00',
          invoiceStudentId: STUDENT_B,
          invoiceStatus: 'unpaid',
          invoiceAccountingStatus: 'gl_posted',
          invoiceBalanceAmount: '400.00',
          applyAmount: '100.00',
        }),
      (err: unknown) =>
        (err as { code?: string; status?: number }).code === 'CROSS_STUDENT_WALLET_APPLICATION' &&
        (err as { statusCode?: number }).statusCode === 403,
    );

    assert.throws(
      () =>
        validateWalletInvoiceApplication({
          walletStudentId: STUDENT_A,
          walletStatus: 'active',
          walletBalance: '500.00',
          invoiceStudentId: STUDENT_A,
          invoiceStatus: 'cancelled',
          invoiceAccountingStatus: 'gl_posted',
          invoiceBalanceAmount: '400.00',
          applyAmount: '100.00',
        }),
      (err: unknown) => (err as { code?: string }).code === 'INVOICE_CANCELLED',
    );

    assert.throws(
      () =>
        validateWalletInvoiceApplication({
          walletStudentId: STUDENT_A,
          walletStatus: 'active',
          walletBalance: '500.00',
          invoiceStudentId: STUDENT_A,
          invoiceStatus: 'paid',
          invoiceAccountingStatus: 'gl_posted',
          invoiceBalanceAmount: '0.00',
          applyAmount: '100.00',
        }),
      (err: unknown) => (err as { code?: string }).code === 'INVOICE_ALREADY_PAID',
    );

    assert.throws(
      () =>
        validateWalletInvoiceApplication({
          walletStudentId: STUDENT_A,
          walletStatus: 'active',
          walletBalance: '500.00',
          invoiceStudentId: STUDENT_A,
          invoiceStatus: 'unpaid',
          invoiceAccountingStatus: 'legacy_unposted',
          invoiceBalanceAmount: '400.00',
          applyAmount: '100.00',
        }),
      (err: unknown) => (err as { code?: string }).code === 'LEGACY_INVOICE_GL_MISMATCH',
    );

    assert.throws(
      () =>
        validateWalletInvoiceApplication({
          walletStudentId: STUDENT_A,
          walletStatus: 'active',
          walletBalance: '500.00',
          invoiceStudentId: STUDENT_A,
          invoiceStatus: 'partial',
          invoiceAccountingStatus: 'gl_posted',
          invoiceBalanceAmount: '150.00',
          applyAmount: '150.01',
        }),
      (err: unknown) => (err as { code?: string }).code === 'APPLICATION_EXCEEDS_INVOICE_BALANCE',
    );
  });

  it('computes accurate post-application wallet and invoice balances', () => {
    const res = validateWalletInvoiceApplication({
      walletStudentId: STUDENT_A,
      walletStatus: 'active',
      walletBalance: '1000.00',
      invoiceStudentId: STUDENT_A,
      invoiceStatus: 'partial',
      invoiceAccountingStatus: 'gl_posted',
      invoiceBalanceAmount: '600.00',
      applyAmount: '450.25',
    });
    assert.deepEqual(res, {
      applyAmount: '450.25',
      nextWalletBalance: '549.75',
      nextInvoiceBalance: '149.75',
    });
  });
});

describe('Stage 6C Part 5 — Refund Sequences, Availability & Disposition Summary', () => {
  it('formats yearly sequential refund numbers cleanly', () => {
    assert.deepEqual(buildRefundSequenceKey('2026-12-28'), { key: 'RFD:2026', year: '2026' });
    assert.equal(formatRefundNumber('2026', 1), 'RFD-2026-000001');
    assert.equal(formatRefundNumber('2026', 987), 'RFD-2026-000987');
    assert.throws(() => formatRefundNumber('2026', 0));
  });

  it('subtracts pending_approval, approved, and paid refunds to prevent double refunding', () => {
    const ok = computeRefundSourceAvailability({
      sourceType: 'unallocated_payment',
      grossAvailableAmount: '1000.00',
      existingCommittedRefundAmounts: ['250.00', '150.00', '100.00'],
      requestedAmount: '500.00',
    });
    assert.deepEqual(ok, {
      grossAmount: '1000.00',
      alreadyCommitted: '500.00',
      remainingAvailable: '500.00',
      requestedAmount: '500.00',
    });

    assert.throws(
      () =>
        computeRefundSourceAvailability({
          sourceType: 'wallet_credit',
          grossAvailableAmount: '1000.00',
          existingCommittedRefundAmounts: ['600.00', '300.00'],
          requestedAmount: '100.01',
        }),
      (err: unknown) =>
        (err as { code?: string; status?: number }).code === 'REFUND_EXCEEDS_AVAILABLE' &&
        (err as { statusCode?: number }).statusCode === 409,
    );
  });

  it('computes accurate payment refund disposition summary including reversed zeroing', () => {
    const active = computePaymentRefundDispositionSummary({
      paymentAmount: '5000.00',
      activeAllocatedAmount: '3000.00',
      unallocatedAmount: '1200.00',
      creditedToWalletAmount: '800.00',
      previousPaidRefundAmount: '500.00',
      pendingOrApprovedRefundAmount: '300.00',
      isReversed: false,
    });
    assert.equal(active.remainingRefundableAmount, '4200.00');
    assert.equal(active.reversedAmount, '0.00');

    const reversed = computePaymentRefundDispositionSummary({
      paymentAmount: '5000.00',
      activeAllocatedAmount: '0.00',
      unallocatedAmount: '0.00',
      creditedToWalletAmount: '0.00',
      previousPaidRefundAmount: '0.00',
      pendingOrApprovedRefundAmount: '0.00',
      isReversed: true,
    });
    assert.equal(reversed.remainingRefundableAmount, '0.00');
    assert.equal(reversed.reversedAmount, '5000.00');
  });
});

describe('Stage 6C Part 5 — Balanced Double-Entry Journal Builders', () => {
  it('uses canonical seeded system ledger codes (2300 Refunds Payable, 5900 Fee Waivers)', () => {
    assert.equal(REFUND_SYSTEM_LEDGER_CODES.REFUNDS_PAYABLE, '2300');
    assert.equal(REFUND_SYSTEM_LEDGER_CODES.WAIVER_EXPENSE, '5900');
  });

  it('builds balanced wallet application journal (DR 2200 / CR 1100)', () => {
    const { lines } = buildWalletApplicationJournalLines({
      studentId: STUDENT_A,
      invoiceNumber: 'INV-2026-0001',
      walletLiabilityLedgerId: LEDGER_WALLET,
      receivableLedgerId: LEDGER_AR,
      amount: '450.25',
    });
    const balance = checkBalanced(lines);
    assert.equal(balance.totalDebit, '450.25');
    assert.equal(balance.totalCredit, '450.25');
    assert.equal(lines[0]!.ledgerAccountId, LEDGER_WALLET);
    assert.equal(lines[1]!.ledgerAccountId, LEDGER_AR);
  });

  it('requires explicit non-control counterpart account for manual wallet adjustments', () => {
    assert.throws(
      () =>
        buildWalletManualAdjustmentJournalLines({
          studentId: STUDENT_A,
          direction: 'credit',
          walletLiabilityLedgerId: LEDGER_WALLET,
          counterpartLedgerId: '',
          amount: '100.00',
          reason: 'Missing counterpart',
        }),
      (err: unknown) => (err as { code?: string }).code === 'COUNTERPART_LEDGER_REQUIRED',
    );

    assert.throws(
      () =>
        buildWalletManualAdjustmentJournalLines({
          studentId: STUDENT_A,
          direction: 'debit',
          walletLiabilityLedgerId: LEDGER_WALLET,
          counterpartLedgerId: LEDGER_WALLET,
          amount: '100.00',
          reason: 'Same account forbidden',
        }),
      (err: unknown) => (err as { code?: string }).code === 'INVALID_COUNTERPART_ACCOUNT',
    );

    const creditAdj = buildWalletManualAdjustmentJournalLines({
      studentId: STUDENT_A,
      direction: 'credit',
      walletLiabilityLedgerId: LEDGER_WALLET,
      counterpartLedgerId: LEDGER_COUNTERPART,
      amount: '250.00',
      reason: 'Approved goodwill credit',
    });
    assert.equal(checkBalanced(creditAdj.lines).totalDebit, '250.00');
    assert.equal(creditAdj.lines[0]!.ledgerAccountId, LEDGER_COUNTERPART);
    assert.equal(creditAdj.lines[1]!.ledgerAccountId, LEDGER_WALLET);

    const debitAdj = buildWalletManualAdjustmentJournalLines({
      studentId: STUDENT_A,
      direction: 'debit',
      walletLiabilityLedgerId: LEDGER_WALLET,
      counterpartLedgerId: LEDGER_COUNTERPART,
      amount: '75.00',
      reason: 'Approved write-off adjustment',
    });
    assert.equal(checkBalanced(debitAdj.lines).totalDebit, '75.00');
    assert.equal(debitAdj.lines[0]!.ledgerAccountId, LEDGER_WALLET);
    assert.equal(debitAdj.lines[1]!.ledgerAccountId, LEDGER_COUNTERPART);
  });

  it('builds balanced two-step refund accrual and payout journals', () => {
    const sources = [
      { sourceType: 'unallocated_payment' as const, debitId: LEDGER_UNALLOC },
      { sourceType: 'wallet_credit' as const, debitId: LEDGER_WALLET },
      { sourceType: 'payment_allocation' as const, debitId: LEDGER_AR },
    ];
    for (const s of sources) {
      const accrual = buildRefundAccrualJournalLines({
        sourceType: s.sourceType,
        studentId: STUDENT_A,
        refundNumber: 'RFD-2026-000001',
        debitLedgerAccountId: s.debitId,
        refundsPayableLedgerId: LEDGER_REFUNDS_PAYABLE,
        amount: '300.00',
      });
      assert.equal(checkBalanced(accrual.lines).totalDebit, '300.00');
      assert.equal(accrual.lines[0]!.ledgerAccountId, s.debitId);
      assert.equal(accrual.lines[1]!.ledgerAccountId, LEDGER_REFUNDS_PAYABLE);
    }

    const payout = buildRefundPayoutJournalLines({
      studentId: STUDENT_A,
      refundNumber: 'RFD-2026-000001',
      financialAccountId: FIN_ACCOUNT_ID,
      financialAccountLedgerId: LEDGER_CASH,
      refundsPayableLedgerId: LEDGER_REFUNDS_PAYABLE,
      amount: '300.00',
    });
    assert.equal(checkBalanced(payout.lines).totalDebit, '300.00');
    assert.equal(payout.lines[0]!.ledgerAccountId, LEDGER_REFUNDS_PAYABLE);
    assert.equal(payout.lines[1]!.ledgerAccountId, LEDGER_CASH);
    assert.equal(payout.lines[1]!.financialAccountId, FIN_ACCOUNT_ID);
  });

  it('builds balanced waiver journal (DR 5900 / CR 1100)', () => {
    const waiver = buildWaiverJournalLines({
      studentId: STUDENT_A,
      invoiceNumber: 'INV-2026-0009',
      waiverExpenseLedgerId: LEDGER_WAIVER,
      receivableLedgerId: LEDGER_AR,
      amount: '500.00',
      waiverType: 'scholarship',
    });
    assert.equal(checkBalanced(waiver.lines).totalDebit, '500.00');
    assert.equal(waiver.lines[0]!.ledgerAccountId, LEDGER_WAIVER);
    assert.equal(waiver.lines[1]!.ledgerAccountId, LEDGER_AR);
  });
});

describe('Stage 6C Part 5 — Maker/Checker & Dual-Key RBAC Matrix', () => {
  it('blocks self-approval and self-rejection even for admin users', () => {
    for (const action of ['approve', 'reject'] as const) {
      assert.throws(
        () =>
          evaluateApprovalDecision({
            status: 'pending',
            requestedBy: USER_MAKER,
            actorUserId: USER_MAKER,
            actorRole: 'admin',
            actorPermissions: ['finance.approvals.decide'],
            requiredPermission: 'finance.approvals.decide',
            action,
            reason: 'Self decision attempt',
          }),
        (err: unknown) =>
          (err as { code?: string; status?: number }).code === 'SELF_APPROVAL_FORBIDDEN' &&
          (err as { statusCode?: number }).statusCode === 403,
      );
    }
  });

  it('blocks unauthorized checker and permits distinct authorized checker', () => {
    assert.throws(
      () =>
        evaluateApprovalDecision({
          status: 'pending',
          requestedBy: USER_MAKER,
          actorUserId: USER_CHECKER,
          actorRole: 'teacher',
          actorPermissions: ['attendance.mark'],
          requiredPermission: 'finance.approvals.decide',
          action: 'approve',
          reason: null,
        }),
      (err: unknown) => (err as { code?: string }).code === 'FORBIDDEN',
    );

    assert.doesNotThrow(() =>
      evaluateApprovalDecision({
        status: 'pending',
        requestedBy: USER_MAKER,
        actorUserId: USER_CHECKER,
        actorRole: 'accountant',
        actorPermissions: ['finance.approvals.decide'],
        requiredPermission: 'finance.approvals.decide',
        action: 'approve',
        reason: 'Verified bank transfer reversal',
      }),
    );
  });

  it('restricts parent/student strictly to wallet.read and honors dual-key staff permissions', () => {
    const allActions: FinancePart5Action[] = [
      'wallet.read',
      'wallet.freeze',
      'wallet.adjust.request',
      'wallet.adjust.approve',
      'wallet.apply',
      'wallet.refund.request',
      'wallet.refund.approve',
      'wallet.refund.execute',
      'finance.refund.request',
      'finance.refund.approve',
      'finance.refund.execute',
      'finance.payment.reverse.request',
      'finance.payment.reverse.approve',
      'finance.payment.reverse.execute',
    ];

    for (const role of ['student', 'parent']) {
      for (const action of allActions) {
        assert.equal(
          hasPart5Permission(role, ['finance.read'], action),
          action === 'wallet.read',
          `${role} permission mismatch for ${action}`,
        );
      }
    }

    // Legacy DB-seeded equivalents work cleanly without migration 016.
    assert.equal(hasPart5Permission('accountant', ['finance.payments.record'], 'wallet.apply'), true);
    assert.equal(
      hasPart5Permission('accountant', ['finance.approvals.decide'], 'finance.refund.approve'),
      true,
    );
    assert.equal(
      hasPart5Permission('accountant', ['finance.payments.refund'], 'finance.refund.execute'),
      true,
    );
    // Exact granular permissions also work directly.
    assert.equal(
      hasPart5Permission('staff', ['wallet.adjust.request'], 'wallet.adjust.request'),
      true,
    );
    assert.equal(
      hasPart5Permission('staff', ['wallet.adjust.request'], 'wallet.adjust.approve'),
      false,
    );
    // Teacher without finance permissions denied all.
    for (const action of allActions) {
      assert.equal(hasPart5Permission('teacher', ['attendance.mark'], action), false);
    }
  });
});

describe('Stage 6C Part 5 — Zod Validation & Static Security/Wiring Verification', () => {
  it('validates all Part 5 Zod request schemas', () => {
    assert.ok(freezeWalletSchema.safeParse({ reason: 'Suspected duplicate credit' }).success);
    assert.ok(!freezeWalletSchema.safeParse({ reason: 'x' }).success);
    assert.ok(unfreezeWalletSchema.safeParse({ reason: 'Audit cleared' }).success);

    assert.ok(
      applyWalletToInvoiceSchema.safeParse({
        invoiceId: INVOICE_ID,
        amount: '250.00',
        allocationDate: '2026-12-28',
        idempotencyKey: 'wallet-apply-0001',
      }).success,
    );
    assert.ok(
      !applyWalletToInvoiceSchema.safeParse({
        invoiceId: INVOICE_ID,
        amount: '-5.00',
        allocationDate: '2026-12-28',
      }).success,
    );

    assert.ok(
      requestWalletAdjustmentSchema.safeParse({
        direction: 'credit',
        amount: '100.00',
        counterpartLedgerAccountId: LEDGER_COUNTERPART,
        adjustmentDate: '2026-12-28',
        reason: 'Scholarship overpayment correction',
      }).success,
    );
    assert.ok(
      !requestWalletAdjustmentSchema.safeParse({
        direction: 'credit',
        amount: '100.00',
        adjustmentDate: '2026-12-28',
        reason: 'Missing counterpart account',
      }).success,
    );

    assert.ok(requestWalletTxReversalSchema.safeParse({ reason: 'Erroneous entry' }).success);

    assert.ok(
      createRefundRequestSchema.safeParse({
        studentId: STUDENT_A,
        sourceType: 'wallet_credit',
        sourceReferenceId: STUDENT_A,
        amount: '200.00',
        reason: 'Withdrawal refund',
      }).success,
    );
    assert.ok(
      !createRefundRequestSchema.safeParse({
        studentId: STUDENT_A,
        sourceType: 'unallocated_payment',
        sourceReferenceId: PAYMENT_ID,
        amount: '200.00',
        reason: 'Missing paymentId must fail',
      }).success,
    );

    assert.ok(listRefundsQuerySchema.safeParse({ status: 'approved', page: '1' }).success);
    assert.ok(decideRefundSchema.safeParse({}).success);
    assert.ok(!rejectRefundSchema.safeParse({ reason: 'no' }).success);
    assert.ok(rejectRefundSchema.safeParse({ reason: 'Insufficient documentation' }).success);
    assert.ok(
      executeRefundSchema.safeParse({
        payoutFinancialAccountId: FIN_ACCOUNT_ID,
        payoutDate: '2026-12-28',
      }).success,
    );
  });

  it('wires locking, legacy isolation, maker/checker execution, and all routes cleanly', () => {
    const walletSvc = fs.readFileSync(
      path.resolve('server/services/financeWalletService.ts'),
      'utf8',
    );
    const refundSvc = fs.readFileSync(
      path.resolve('server/services/financeRefundService.ts'),
      'utf8',
    );
    const execSvc = fs.readFileSync(
      path.resolve('server/services/financeApprovalExecutionService.ts'),
      'utf8',
    );
    const acctRepo = fs.readFileSync(
      path.resolve('server/repositories/accountingRepository.ts'),
      'utf8',
    );
    const routes = fs.readFileSync(
      path.resolve('server/routes/financeWalletRefund.routes.ts'),
      'utf8',
    );
    const mainRoutes = fs.readFileSync(path.resolve('server/routes/finance.routes.ts'), 'utf8');
    const financeView = fs.readFileSync(
      path.resolve('src/components/finance/FinanceView.tsx'),
      'utf8',
    );
    const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
    };

    // Advisory + row-level locks.
    assert.match(walletSvc, /pg_advisory_xact_lock\(hashtext\('student_wallet:'/);
    assert.match(walletSvc, /pg_advisory_xact_lock\(hashtext\('wallet_apply_idem:'/);
    assert.match(refundSvc, /pg_advisory_xact_lock\(hashtext\('refund_idem:'/);
    assert.match(refundSvc, /FOR UPDATE/);
    assert.match(execSvc, /FOR UPDATE/);

    // Explicit legacy non-GL refund rejection (no fabricated journals).
    assert.match(refundSvc, /LEGACY_REFUND_REQUIRES_GL_CUTOVER/);

    // Self-approval guard present in both approval repo and refund service.
    assert.match(acctRepo, /evaluateApprovalDecision/);
    assert.match(refundSvc, /SELF_APPROVAL_FORBIDDEN/);

    // All 5 approval types delegated cleanly via financeApprovalExecutionService.
    assert.match(acctRepo, /financeApprovalExecutionService/);
    for (const type of [
      "'refund'",
      "'payment_reversal'",
      "'allocation_reversal'",
      "'wallet_adjustment'",
      "'waiver'",
    ]) {
      assert.ok(execSvc.includes(type), `Missing approval executor branch for ${type}`);
    }

    // Payment reversal routes delegate through decideApprovalRequest (no direct bypass).
    assert.match(mainRoutes, /financeRouter\.use\(financeWalletRefundRouter\)/);
    assert.match(routes, /decideApprovalRequest\(/);
    for (const route of [
      "'/students/:studentId/wallet'",
      "'/students/:studentId/wallet/transactions'",
      "'/students/:studentId/wallet/freeze'",
      "'/students/:studentId/wallet/unfreeze'",
      "'/students/:studentId/wallet/apply'",
      "'/students/:studentId/wallet/adjustments'",
      "'/students/:studentId/wallet/transactions/:txId/reverse'",
      "'/payments/:id/refund-disposition'",
      "'/refunds'",
      "'/students/:studentId/refunds'",
      "'/refunds/:id'",
      "'/refunds/:id/approve'",
      "'/refunds/:id/reject'",
      "'/refunds/:id/execute'",
      "'/payment-reversals/:id/approve'",
      "'/payment-reversals/:id/reject'",
      "'/payment-reversals/:id/execute'",
    ]) {
      assert.ok(routes.includes(route), `Missing Part 5 route ${route}`);
    }

    // Frontend tabs mounted without React Router or ORMs.
    assert.match(financeView, /<WalletsPanel/);
    assert.match(financeView, /<RefundsPanel/);
    assert.equal(pkg.dependencies?.['react-router'], undefined);
    assert.equal(pkg.dependencies?.['react-router-dom'], undefined);
    assert.equal(pkg.dependencies?.['prisma'], undefined);
    assert.equal(pkg.dependencies?.['typeorm'], undefined);
  });
});
