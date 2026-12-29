import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { evaluateApprovalDecision, validateJournalLines } from './financeAccounting.ts';
import { computeInvoiceNextStatus, computePaymentBalanceSummary } from './financePayments.ts';
import {
  buildRefundAccrualJournalLines,
  buildRefundPayoutJournalLines,
  buildWaiverJournalLines,
  buildWalletApplicationJournalLines,
  computePaymentRefundDispositionSummary,
  computeWalletBalanceFromTransactions,
  hasPart5Permission,
} from './financeWalletRefund.ts';

function readProjectFile(relPath: string): string {
  return readFileSync(new URL(`../../${relPath}`, import.meta.url), 'utf8');
}

describe('Stage 6C Part 7 — SQL Schema & Cross-Service Integration Contracts', () => {
  it('fee_payments UPDATE statements in approval execution never reference nonexistent columns', () => {
    const src = readProjectFile('server/services/financeApprovalExecutionService.ts');
    const feePaymentUpdates = [...src.matchAll(/UPDATE\s+fee_payments\s+SET([\s\S]*?)WHERE/gi)];
    assert.ok(feePaymentUpdates.length >= 2, 'Expected at least two UPDATE fee_payments blocks');

    for (const match of feePaymentUpdates) {
      const setClause = match[1] ?? '';
      assert.equal(
        /\breversal_journal_entry_id\b/.test(setClause),
        false,
        'fee_payments does not have column reversal_journal_entry_id in migrations 008/015',
      );
      assert.equal(
        /\breversal_approval_request_id\b/.test(setClause),
        false,
        'fee_payments does not have column reversal_approval_request_id in migrations 008/015',
      );
    }

    // Confirm payment_allocations still stores both reversal columns (defined in migration 015).
    const m015 = readProjectFile('server/db/migrations/015_payment_allocations_receipts_wallet_refunds.sql');
    assert.match(m015, /reversal_journal_entry_id\s+UUID/);
    assert.match(m015, /reversal_approval_request_id\s+UUID/);
    assert.match(src, /UPDATE\s+payment_allocations[\s\S]*?reversal_journal_entry_id/);
  });

  it('every column assigned in UPDATE fee_payments across Stage 6C services exists in migrations 008 or 015', () => {
    const m008 = readProjectFile('server/db/migrations/008_fees_finance.sql');
    const m015 = readProjectFile('server/db/migrations/015_payment_allocations_receipts_wallet_refunds.sql');
    const combined = `${m008}\n${m015}`;

    const serviceFiles = [
      'server/services/financePaymentService.ts',
      'server/services/financeApprovalExecutionService.ts',
      'server/services/financeRefundService.ts',
      'server/services/financeWalletService.ts',
      'server/repositories/financeRepository.ts',
    ];

    for (const file of serviceFiles) {
      const src = readProjectFile(file);
      const matches = [...src.matchAll(/UPDATE\s+fee_payments\s+SET([\s\S]*?)WHERE/gi)];
      for (const m of matches) {
        const setClause = m[1] ?? '';
        const colNames = [...setClause.matchAll(/(?:^|,)\s*([a-z_]+)\s*=/gim)].map((c) => c[1]!);
        for (const col of colNames) {
          const exists = new RegExp(`\\b${col}\\b`).test(combined);
          assert.equal(exists, true, `${file} updates unknown fee_payments column "${col}"`);
        }
      }
    }
  });

  it('library_fines status stays synchronized across wallet apply, waiver, allocation reversal, payment reversal, and refund', () => {
    const walletSrc = readProjectFile('server/services/financeWalletService.ts');
    const approvalExecSrc = readProjectFile('server/services/financeApprovalExecutionService.ts');
    const refundSrc = readProjectFile('server/services/financeRefundService.ts');
    const financeRepoSrc = readProjectFile('server/repositories/financeRepository.ts');

    // Settle on zero balance
    assert.match(walletSrc, /if\s*\(nextBalanceMinor\s*===\s*0n\)[\s\S]{0,220}SET\s+status\s*=\s*'settled'/);
    assert.match(approvalExecSrc, /if\s*\(nextBalMinor\s*===\s*0n\)[\s\S]{0,220}SET\s+status\s*=\s*'settled'/);
    assert.match(financeRepoSrc, /if\s*\(nextBalanceMinor\s*===\s*0n\)[\s\S]{0,220}SET\s+status\s*=\s*'settled'/);

    // Reopen on positive balance
    const reopenCount = (approvalExecSrc.match(/SET\s+status\s*=\s*'invoiced'/g) ?? []).length;
    assert.ok(
      reopenCount >= 2,
      `Expected library_fines reopen in both reverseAllocationRecordTx and legacy payment reversal fallback (found ${reopenCount})`,
    );
    assert.match(refundSrc, /if\s*\(nextBalanceMinor\s*>\s*0n\)[\s\S]{0,220}SET\s+status\s*=\s*'invoiced'/);
  });

  it('GL-posted waivers require maker/checker approval and cannot bypass GL with single-user execution', () => {
    const repoSrc = readProjectFile('server/repositories/financeRepository.ts');
    const routeSrc = readProjectFile('server/routes/finance.routes.ts');
    const viewSrc = readProjectFile('src/components/finance/FinanceView.tsx');

    assert.match(repoSrc, /if\s*\(inv\.accounting_status\s*===\s*'gl_posted'\)[\s\S]{0,400}createApprovalRequestTx/);
    assert.match(repoSrc, /requestType:\s*'waiver'/);
    assert.match(routeSrc, /res\.status\(result\.approvalRequired\s*\?\s*202\s*:\s*201\)\.json\(result\)/);
    assert.match(viewSrc, /if\s*\(res\.approvalRequired\)/);
  });

  it('recordFeePayment propagates dual receipts for GL-posted invoices so the UI shows receipt shortcut', () => {
    const repoSrc = readProjectFile('server/repositories/financeRepository.ts');
    const glBranchMatch = repoSrc.match(/const invUpdate = result\.allocation\?\.invoiceUpdates\[0\];([\s\S]{0,360})\}/);
    assert.ok(glBranchMatch, 'Expected gl_posted branch return block in recordFeePayment');
    assert.match(glBranchMatch[1]!, /receipts:\s*result\.receipts/);
  });

  it('reports route preserves LEFT JOIN student_fee_invoices for nullable fee_payments.invoice_id', () => {
    const reportsSrc = readProjectFile('server/routes/reports.routes.ts');
    assert.match(reportsSrc, /LEFT\s+JOIN\s+student_fee_invoices/i);
    assert.equal(/INNER\s+JOIN\s+student_fee_invoices\s+\w+\s+ON\s+\w+\.id\s*=\s*\w+\.invoice_id/i.test(reportsSrc), false);
  });
});

describe('Stage 6C Part 7 — Financial & Security Invariant Regressions', () => {
  it('maker/checker forbids self-approval even when actor role is admin (no Super Admin bypass)', () => {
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
      (err: unknown) => (err as { code?: string }).code === 'SELF_APPROVAL_FORBIDDEN',
    );
  });

  it('family roles (student/parent) only get wallet.read and never mutating Part 5 actions', () => {
    assert.equal(hasPart5Permission('student', ['finance.read'], 'wallet.read'), true);
    assert.equal(hasPart5Permission('parent', ['finance.read'], 'wallet.read'), true);
    assert.equal(hasPart5Permission('student', ['finance.read', 'finance.payments.record'], 'wallet.apply'), false);
    assert.equal(hasPart5Permission('parent', ['finance.read', 'finance.approvals.decide'], 'finance.refund.approve'), false);
    assert.equal(hasPart5Permission('student', ['finance.read'], 'wallet.refund.request'), false);
  });

  it('payment balance conservation holds for split allocation + wallet credit + unallocated', () => {
    const summary = computePaymentBalanceSummary({
      paymentAmount: '1500.00',
      allocatedAmount: '900.00',
      unallocatedAmount: '200.00',
      creditedToWalletAmount: '400.00',
      refundedAmount: '0.00',
    });
    assert.equal(summary.accountedTotal, '1500.00');
    assert.equal(summary.varianceAmount, '0.00');
    assert.equal(summary.isBalanced, true);

    const drifted = computePaymentBalanceSummary({
      paymentAmount: '1500.00',
      allocatedAmount: '900.00',
      unallocatedAmount: '150.00',
      creditedToWalletAmount: '400.00',
      refundedAmount: '0.00',
    });
    assert.equal(drifted.varianceAmount, '50.00');
    assert.equal(drifted.isBalanced, false);
  });

  it('payment refund disposition prevents over-refunding and zeroes remaining balance after reversal', () => {
    const active = computePaymentRefundDispositionSummary({
      paymentAmount: '1000.00',
      activeAllocatedAmount: '600.00',
      unallocatedAmount: '200.00',
      creditedToWalletAmount: '200.00',
      previousPaidRefundAmount: '150.00',
      pendingOrApprovedRefundAmount: '250.00',
      isReversed: false,
    });
    assert.equal(active.remainingRefundableAmount, '600.00');

    const reversed = computePaymentRefundDispositionSummary({
      paymentAmount: '1000.00',
      activeAllocatedAmount: '0.00',
      unallocatedAmount: '0.00',
      creditedToWalletAmount: '0.00',
      previousPaidRefundAmount: '150.00',
      pendingOrApprovedRefundAmount: '0.00',
      isReversed: true,
    });
    assert.equal(reversed.remainingRefundableAmount, '0.00');
    assert.equal(reversed.reversedAmount, '1000.00');
  });

  it('wallet balance is derived strictly from signed transactions and invoice status transitions stay accurate', () => {
    const balance = computeWalletBalanceFromTransactions(['500.00', '-125.50', '75.50', '-50.00']);
    assert.equal(balance, '400.00');
    assert.equal(
      computeInvoiceNextStatus({ nextPaidMinor: 100000n, nextBalanceMinor: 0n, isPastDue: true }),
      'paid',
    );
    assert.equal(
      computeInvoiceNextStatus({ nextPaidMinor: 50000n, nextBalanceMinor: 50000n, isPastDue: false }),
      'partial',
    );
    assert.equal(
      computeInvoiceNextStatus({ nextPaidMinor: 0n, nextBalanceMinor: 100000n, isPastDue: true }),
      'overdue',
    );
  });

  it('all Stage 6C wallet, waiver, refund accrual, and refund payout journal builders remain strictly balanced', () => {
    const walletApp = buildWalletApplicationJournalLines({
      studentId: 'stu-1',
      invoiceNumber: 'INV-2026-000001',
      walletLiabilityLedgerId: 'led-2200',
      receivableLedgerId: 'led-1100',
      amount: '300.00',
    });
    const waiver = buildWaiverJournalLines({
      studentId: 'stu-1',
      invoiceNumber: 'INV-2026-000001',
      waiverExpenseLedgerId: 'led-5900',
      receivableLedgerId: 'led-1100',
      amount: '125.00',
      waiverType: 'scholarship',
    });
    const refAccrual = buildRefundAccrualJournalLines({
      studentId: 'stu-1',
      refundNumber: 'RFD-2026-000001',
      sourceType: 'payment_allocation',
      debitLedgerAccountId: 'led-1100',
      refundsPayableLedgerId: 'led-2300',
      amount: '200.00',
    });
    const refPayout = buildRefundPayoutJournalLines({
      studentId: 'stu-1',
      refundNumber: 'RFD-2026-000001',
      refundsPayableLedgerId: 'led-2300',
      financialAccountId: 'fa-1',
      financialAccountLedgerId: 'led-1010',
      amount: '200.00',
    });

    const accounts = new Map([
      ['led-1010', { id: 'led-1010', code: '1010', name: 'Cash on Hand', isActive: true, isControlAccount: false, isSystem: true }],
      ['led-1100', { id: 'led-1100', code: '1100', name: 'Student AR', isActive: true, isControlAccount: true, isSystem: true }],
      ['led-2200', { id: 'led-2200', code: '2200', name: 'Student Credit Wallet', isActive: true, isControlAccount: true, isSystem: true }],
      ['led-2300', { id: 'led-2300', code: '2300', name: 'Refunds Payable', isActive: true, isControlAccount: true, isSystem: true }],
      ['led-5900', { id: 'led-5900', code: '5900', name: 'Fee Waivers & Discounts', isActive: true, isControlAccount: false, isSystem: true }],
    ]);

    for (const lines of [walletApp.lines, waiver.lines, refAccrual.lines, refPayout.lines]) {
      const checked = validateJournalLines(lines, accounts, { allowControlAccounts: true });
      assert.equal(checked.totalDebit, checked.totalCredit);
    }
  });
});
