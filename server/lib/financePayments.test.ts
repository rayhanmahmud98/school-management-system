import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  collectPaymentSchema,
  createPaymentAllocationSchema,
} from '../../shared/schemas/finance.ts';
import { validateJournalLines, type LedgerAccountPolicy } from './financeAccounting.ts';
import {
  buildAllocationJournalLines,
  buildExcessToWalletJournalLines,
  buildInvoiceRecognitionLines,
  buildPaymentConfirmationLines,
  computeInvoiceNextStatus,
  computePaymentBalanceSummary,
  computeRequestFingerprint,
  sortIdsForDeterministicLocking,
  validateMultiInvoiceAllocations,
  type InvoiceCandidateForAllocation,
} from './financePayments.ts';
import { reverseFeePayment } from '../repositories/financeRepository.ts';

const STUDENT_A = '11111111-1111-4111-8111-111111111111';
const STUDENT_B = '22222222-2222-4222-8222-222222222222';
const ACC_CASH = '33333333-3333-4333-8333-333333333331';
const ACC_AR = '33333333-3333-4333-8333-333333333332';
const ACC_UNALLOC = '33333333-3333-4333-8333-333333333333';
const ACC_WALLET = '33333333-3333-4333-8333-333333333334';
const ACC_TUITION_REV = '33333333-3333-4333-8333-333333333335';
const ACC_EXAM_REV = '33333333-3333-4333-8333-333333333336';
const FIN_ACC_ID = '44444444-4444-4444-8444-444444444441';
const CAT_TUITION = '55555555-5555-4555-8555-555555555551';
const CAT_EXAM = '55555555-5555-4555-8555-555555555552';
const JE_REC_A = '66666666-6666-4666-8666-666666666661';
const JE_REC_B = '66666666-6666-4666-8666-666666666662';
const INV_A = '77777777-7777-4777-8777-777777777771';
const INV_B = '77777777-7777-4777-8777-777777777772';
const INV_C = '77777777-7777-4777-8777-777777777773';
const INV_LEGACY = '77777777-7777-4777-8777-777777777774';
const INV_OTHER = '77777777-7777-4777-8777-777777777775';
const ITEM_A1 = '88888888-8888-4888-8888-888888888881';
const ITEM_A2 = '88888888-8888-4888-8888-888888888882';
const ITEM_B1 = '88888888-8888-4888-8888-888888888883';
const ITEM_C1 = '88888888-8888-4888-8888-888888888884';
const ITEM_L1 = '88888888-8888-4888-8888-888888888885';
const ITEM_O1 = '88888888-8888-4888-8888-888888888886';

const LEDGER_POLICY_MAP = new Map<string, LedgerAccountPolicy>([
  [ACC_CASH, { id: ACC_CASH, code: '1000.CASH1', isActive: true, isControlAccount: true }],
  [ACC_AR, { id: ACC_AR, code: '1100', isActive: true, isControlAccount: true }],
  [ACC_UNALLOC, { id: ACC_UNALLOC, code: '2100', isActive: true, isControlAccount: true }],
  [ACC_WALLET, { id: ACC_WALLET, code: '2200', isActive: true, isControlAccount: true }],
  [ACC_TUITION_REV, { id: ACC_TUITION_REV, code: '4010', isActive: true, isControlAccount: false }],
  [ACC_EXAM_REV, { id: ACC_EXAM_REV, code: '4030', isActive: true, isControlAccount: false }],
]);

function makeInvoiceMap(): Map<string, InvoiceCandidateForAllocation> {
  return new Map<string, InvoiceCandidateForAllocation>([
    [
      INV_A,
      {
        invoiceId: INV_A,
        invoiceNumber: 'INV-2026-000001',
        studentId: STUDENT_A,
        status: 'unpaid',
        accountingStatus: 'gl_posted',
        recognitionJournalEntryId: JE_REC_A,
        balanceAmount: '5000.00',
        items: [
          { invoiceItemId: ITEM_A1, categoryId: CAT_TUITION, billedAmount: '3500.00', alreadyAllocatedAmount: '0.00' },
          { invoiceItemId: ITEM_A2, categoryId: CAT_EXAM, billedAmount: '1500.00', alreadyAllocatedAmount: '0.00' },
        ],
      },
    ],
    [
      INV_B,
      {
        invoiceId: INV_B,
        invoiceNumber: 'INV-2026-000002',
        studentId: STUDENT_A,
        status: 'unpaid',
        accountingStatus: 'gl_posted',
        recognitionJournalEntryId: JE_REC_B,
        balanceAmount: '3000.00',
        items: [
          { invoiceItemId: ITEM_B1, categoryId: CAT_TUITION, billedAmount: '3000.00', alreadyAllocatedAmount: '0.00' },
        ],
      },
    ],
    [
      INV_C,
      {
        invoiceId: INV_C,
        invoiceNumber: 'INV-2026-000003',
        studentId: STUDENT_A,
        status: 'unpaid',
        accountingStatus: 'gl_posted',
        recognitionJournalEntryId: JE_REC_B,
        balanceAmount: '2000.00',
        items: [
          { invoiceItemId: ITEM_C1, categoryId: CAT_TUITION, billedAmount: '2000.00', alreadyAllocatedAmount: '0.00' },
        ],
      },
    ],
    [
      INV_LEGACY,
      {
        invoiceId: INV_LEGACY,
        invoiceNumber: 'INV-2025-000099',
        studentId: STUDENT_A,
        status: 'unpaid',
        accountingStatus: 'legacy_unposted',
        recognitionJournalEntryId: null,
        balanceAmount: '1500.00',
        items: [
          { invoiceItemId: ITEM_L1, categoryId: CAT_TUITION, billedAmount: '1500.00', alreadyAllocatedAmount: '0.00' },
        ],
      },
    ],
    [
      INV_OTHER,
      {
        invoiceId: INV_OTHER,
        invoiceNumber: 'INV-2026-000010',
        studentId: STUDENT_B,
        status: 'unpaid',
        accountingStatus: 'gl_posted',
        recognitionJournalEntryId: JE_REC_B,
        balanceAmount: '2500.00',
        items: [
          { invoiceItemId: ITEM_O1, categoryId: CAT_TUITION, billedAmount: '2500.00', alreadyAllocatedAmount: '0.00' },
        ],
      },
    ],
  ]);
}

describe('Stage 6C Part 3: Multi-Invoice Payment & Category Allocation Engine', () => {
  it('allocates BDT 7,000 across Invoice A (5,000 multi-item) and Invoice B (2,000 partial) cleanly', () => {
    const result = validateMultiInvoiceAllocations({
      studentId: STUDENT_A,
      availableAmount: '7000.00',
      paymentAccountingStatus: 'gl_posted',
      invoicesById: makeInvoiceMap(),
      requireItemBreakdownForMultiItem: true,
      requestedAllocations: [
        {
          invoiceId: INV_A,
          amount: '5000.00',
          items: [
            { invoiceItemId: ITEM_A1, amount: '3500.00' },
            { invoiceItemId: ITEM_A2, amount: '1500.00' },
          ],
        },
        {
          invoiceId: INV_B,
          amount: '2000.00',
        },
      ],
    });

    assert.equal(result.totalAllocatedAmount, '7000.00');
    assert.equal(result.remainingUnallocatedAmount, '0.00');
    assert.equal(result.normalized.length, 2);
    assert.equal(result.normalized[0]!.categoryBreakdownStatus, 'complete');
    assert.equal(result.normalized[0]!.items.length, 2);
    // Single-item Invoice B attributes unambiguously to ITEM_B1 without guessing.
    assert.equal(result.normalized[1]!.categoryBreakdownStatus, 'complete');
    assert.equal(result.normalized[1]!.items[0]!.invoiceItemId, ITEM_B1);
  });

  it('supports excess payment leaving unallocated balance and preserves exact conservation invariant', () => {
    const result = validateMultiInvoiceAllocations({
      studentId: STUDENT_A,
      availableAmount: '4500.50',
      paymentAccountingStatus: 'gl_posted',
      invoicesById: makeInvoiceMap(),
      requireItemBreakdownForMultiItem: true,
      requestedAllocations: [{ invoiceId: INV_C, amount: '2000.00' }],
    });

    assert.equal(result.totalAllocatedAmount, '2000.00');
    assert.equal(result.remainingUnallocatedAmount, '2500.50');

    const summary = computePaymentBalanceSummary({
      paymentAmount: '4500.50',
      allocatedAmount: result.totalAllocatedAmount,
      unallocatedAmount: result.remainingUnallocatedAmount,
      creditedToWalletAmount: '0.00',
      refundedAmount: '0.00',
    });
    assert.equal(summary.isBalanced, true);
    assert.equal(summary.varianceAmount, '0.00');

    const unbalanced = computePaymentBalanceSummary({
      paymentAmount: '4500.50',
      allocatedAmount: '2000.00',
      unallocatedAmount: '2000.00',
      creditedToWalletAmount: '0.00',
      refundedAmount: '0.00',
    });
    assert.equal(unbalanced.isBalanced, false);
    assert.equal(unbalanced.varianceAmount, '500.50');
  });

  it('rejects cross-student, legacy unrecognized, duplicate, over-allocated, and mismatched category allocations', () => {
    const invoices = makeInvoiceMap();

    // Cross-student
    assert.throws(
      () =>
        validateMultiInvoiceAllocations({
          studentId: STUDENT_A,
          availableAmount: '5000.00',
          paymentAccountingStatus: 'gl_posted',
          invoicesById: invoices,
          requestedAllocations: [{ invoiceId: INV_OTHER, amount: '1000.00' }],
        }),
      (err: unknown) => (err as { code?: string }).code === 'CROSS_STUDENT_ALLOCATION_FORBIDDEN',
    );

    // Unrecognized legacy invoice blocked for GL-posted payment (prevents negative AR 1100!)
    assert.throws(
      () =>
        validateMultiInvoiceAllocations({
          studentId: STUDENT_A,
          availableAmount: '5000.00',
          paymentAccountingStatus: 'gl_posted',
          invoicesById: invoices,
          requestedAllocations: [{ invoiceId: INV_LEGACY, amount: '500.00' }],
        }),
      (err: unknown) => (err as { code?: string }).code === 'LEGACY_INVOICE_UNRECOGNIZED',
    );

    // Allocation exceeds invoice balance
    assert.throws(
      () =>
        validateMultiInvoiceAllocations({
          studentId: STUDENT_A,
          availableAmount: '10000.00',
          paymentAccountingStatus: 'gl_posted',
          invoicesById: invoices,
          requestedAllocations: [{ invoiceId: INV_C, amount: '2000.01' }],
        }),
      (err: unknown) => (err as { code?: string }).code === 'ALLOCATION_EXCEEDS_INVOICE_BALANCE',
    );

    // Total allocations exceed available payment
    assert.throws(
      () =>
        validateMultiInvoiceAllocations({
          studentId: STUDENT_A,
          availableAmount: '3000.00',
          paymentAccountingStatus: 'gl_posted',
          invoicesById: invoices,
          requestedAllocations: [
            { invoiceId: INV_B, amount: '2000.00' },
            { invoiceId: INV_C, amount: '1500.00' },
          ],
        }),
      (err: unknown) => (err as { code?: string }).code === 'ALLOCATION_EXCEEDS_PAYMENT',
    );

    // Duplicate invoice in same request
    assert.throws(
      () =>
        validateMultiInvoiceAllocations({
          studentId: STUDENT_A,
          availableAmount: '5000.00',
          paymentAccountingStatus: 'gl_posted',
          invoicesById: invoices,
          requestedAllocations: [
            { invoiceId: INV_C, amount: '500.00' },
            { invoiceId: INV_C, amount: '500.00' },
          ],
        }),
      (err: unknown) => (err as { code?: string }).code === 'DUPLICATE_INVOICE_ALLOCATION',
    );

    // Category item sum mismatch
    assert.throws(
      () =>
        validateMultiInvoiceAllocations({
          studentId: STUDENT_A,
          availableAmount: '5000.00',
          paymentAccountingStatus: 'gl_posted',
          invoicesById: invoices,
          requireItemBreakdownForMultiItem: true,
          requestedAllocations: [
            {
              invoiceId: INV_A,
              amount: '3000.00',
              items: [
                { invoiceItemId: ITEM_A1, amount: '2000.00' },
                { invoiceItemId: ITEM_A2, amount: '500.00' },
              ],
            },
          ],
        }),
      (err: unknown) => (err as { code?: string }).code === 'CATEGORY_ALLOCATION_SUM_MISMATCH',
    );

    // Multi-item invoice without breakdown rejected strictly under DB mode (no guessed FIFO!)
    assert.throws(
      () =>
        validateMultiInvoiceAllocations({
          studentId: STUDENT_A,
          availableAmount: '5000.00',
          paymentAccountingStatus: 'gl_posted',
          invoicesById: invoices,
          requireItemBreakdownForMultiItem: true,
          requestedAllocations: [{ invoiceId: INV_A, amount: '3000.00' }],
        }),
      (err: unknown) => (err as { code?: string }).code === 'CATEGORY_BREAKDOWN_REQUIRED',
    );

    // Preview mode (requireItemBreakdownForMultiItem false) marks multi-item omitted breakdown explicitly unallocated
    const preview = validateMultiInvoiceAllocations({
      studentId: STUDENT_A,
      availableAmount: '5000.00',
      paymentAccountingStatus: 'gl_posted',
      invoicesById: invoices,
      requireItemBreakdownForMultiItem: false,
      requestedAllocations: [{ invoiceId: INV_A, amount: '3000.00' }],
    });
    assert.equal(preview.normalized[0]!.categoryBreakdownStatus, 'unallocated');
    assert.equal(preview.normalized[0]!.unallocatedCategoryAmount, '3000.00');
    assert.equal(preview.normalized[0]!.items.length, 0);
  });

  it('produces balanced GL journals for invoice recognition, payment confirmation, allocation, and wallet credit', () => {
    // 1. Invoice recognition: DR 1100 / CR 4010 & 4030
    const invRec = buildInvoiceRecognitionLines({
      studentId: STUDENT_A,
      invoiceNumber: 'INV-2026-000001',
      receivableLedgerAccountId: ACC_AR,
      items: [
        { description: 'Monthly Tuition', categoryId: CAT_TUITION, revenueLedgerAccountId: ACC_TUITION_REV, amount: '3500.00' },
        { description: 'Exam Fee', categoryId: CAT_EXAM, revenueLedgerAccountId: ACC_EXAM_REV, amount: '1500.00' },
      ],
    });
    const invValidated = validateJournalLines(invRec.lines, LEDGER_POLICY_MAP, { allowControlAccounts: true });
    assert.equal(invValidated.totalDebit, '5000.00');
    assert.equal(invValidated.totalCredit, '5000.00');
    assert.equal(invValidated.normalizedLines[0]!.ledgerAccountId, ACC_AR);

    // 2. Payment confirmation: DR Cash / CR 2100 (NO revenue recognition here!)
    const payConf = buildPaymentConfirmationLines({
      studentId: STUDENT_A,
      financialAccountId: FIN_ACC_ID,
      financialAccountLedgerId: ACC_CASH,
      unallocatedReceiptsLedgerId: ACC_UNALLOC,
      receiptNumber: 'RCP-2026-000001',
      paymentMethod: 'cash',
      amount: '10000.00',
    });
    const payValidated = validateJournalLines(payConf.lines, LEDGER_POLICY_MAP, { allowControlAccounts: true });
    assert.equal(payValidated.totalDebit, '10000.00');
    assert.equal(payValidated.normalizedLines.some((l) => l.ledgerAccountId === ACC_TUITION_REV), false);

    // 3. Allocation: DR 2100 / CR 1100 (NO revenue recognition here!)
    const alloc = buildAllocationJournalLines({
      studentId: STUDENT_A,
      receiptNumber: 'RCP-2026-000001',
      unallocatedReceiptsLedgerId: ACC_UNALLOC,
      receivableLedgerAccountId: ACC_AR,
      allocations: [
        { invoiceNumber: 'INV-2026-000001', allocatedAmount: '5000.00' },
        { invoiceNumber: 'INV-2026-000002', allocatedAmount: '2000.00' },
      ],
    });
    const allocValidated = validateJournalLines(alloc.lines, LEDGER_POLICY_MAP, { allowControlAccounts: true });
    assert.equal(allocValidated.totalDebit, '7000.00');
    assert.equal(allocValidated.totalCredit, '7000.00');
    assert.equal(allocValidated.normalizedLines.some((l) => l.ledgerAccountId === ACC_TUITION_REV), false);

    // 4. Excess to wallet: DR 2100 / CR 2200
    const wallet = buildExcessToWalletJournalLines({
      studentId: STUDENT_A,
      receiptNumber: 'RCP-2026-000001',
      unallocatedReceiptsLedgerId: ACC_UNALLOC,
      walletLiabilityLedgerId: ACC_WALLET,
      amount: '3000.00',
    });
    const walletValidated = validateJournalLines(wallet.lines, LEDGER_POLICY_MAP, { allowControlAccounts: true });
    assert.equal(walletValidated.totalDebit, '3000.00');
    assert.equal(walletValidated.totalCredit, '3000.00');
  });

  it('sorts lock IDs deterministically, fingerprints idempotency payloads canonically, and computes invoice statuses', () => {
    const sorted = sortIdsForDeterministicLocking([INV_C, INV_A, INV_B, INV_A]);
    assert.deepEqual(sorted, [INV_A, INV_B, INV_C]);

    assert.equal(
      computeRequestFingerprint({ b: 2, a: 1 }),
      computeRequestFingerprint({ a: 1, b: 2 }),
    );
    assert.notEqual(
      computeRequestFingerprint({ amount: '100.00' }),
      computeRequestFingerprint({ amount: '100.01' }),
    );

    assert.equal(computeInvoiceNextStatus({ nextPaidMinor: 500000n, nextBalanceMinor: 0n, isPastDue: true }), 'paid');
    assert.equal(computeInvoiceNextStatus({ nextPaidMinor: 200000n, nextBalanceMinor: 100000n, isPastDue: false }), 'partial');
    assert.equal(computeInvoiceNextStatus({ nextPaidMinor: 0n, nextBalanceMinor: 100000n, isPastDue: true }), 'overdue');
    assert.equal(computeInvoiceNextStatus({ nextPaidMinor: 0n, nextBalanceMinor: 100000n, isPastDue: false }), 'unpaid');
  });

  it('validates collectPaymentSchema and createPaymentAllocationSchema strictly', () => {
    const good = collectPaymentSchema.safeParse({
      studentId: STUDENT_A,
      financialAccountId: FIN_ACC_ID,
      amount: '7000.00',
      paymentMethod: 'cash',
      paymentDate: '2026-12-28',
      idempotencyKey: 'idem-collect-0001',
      allocations: [{ invoiceId: INV_B, amount: '2000.00' }],
    });
    assert.equal(good.success, true);

    const zero = collectPaymentSchema.safeParse({
      studentId: STUDENT_A,
      financialAccountId: FIN_ACC_ID,
      amount: '0.00',
      paymentMethod: 'cash',
      paymentDate: '2026-12-28',
    });
    assert.equal(zero.success, false);

    const negative = collectPaymentSchema.safeParse({
      studentId: STUDENT_A,
      financialAccountId: FIN_ACC_ID,
      amount: '-50.00',
      paymentMethod: 'cash',
      paymentDate: '2026-12-28',
    });
    assert.equal(negative.success, false);

    const emptyAlloc = createPaymentAllocationSchema.safeParse({
      allocationDate: '2026-12-28',
      allocations: [],
    });
    assert.equal(emptyAlloc.success, false);
  });

  it('permanently blocks direct payment reversal bypass in repository and legacy route', async () => {
    await assert.rejects(
      () =>
        reverseFeePayment(INV_A, 'test bypass attempt', {
          actorUserId: STUDENT_A,
          ipAddress: null,
          userAgent: null,
        }),
      (err: unknown) => (err as { statusCode?: number; code?: string }).statusCode === 409 &&
        (err as { code?: string }).code === 'APPROVAL_REQUIRED',
    );

    const routesSource = fs.readFileSync(
      path.resolve(process.cwd(), 'server/routes/finance.routes.ts'),
      'utf8',
    );
    assert.equal(/\breverseFeePayment\b/.test(routesSource), false);
    assert.match(routesSource, /\/payments\/:id\/reverse[\s\S]*requestPaymentReversal/);
    assert.match(routesSource, /res\.status\(202\)\.json\(result\)/);
  });
});
