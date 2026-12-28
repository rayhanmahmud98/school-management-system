import crypto from 'node:crypto';
import type { InvoiceStatus, PaymentMethod } from '../../shared/schemas/finance.ts';
import { AppError } from './errors.ts';
import type { JournalLineCandidate } from './financeAccounting.ts';
import { fromMinorUnits, toMinorUnits } from './money.ts';

export type AccountingStatus = 'legacy_unposted' | 'gl_posted' | 'verified_legacy';

export const SYSTEM_LEDGER_CODES = {
  STUDENT_AR: '1100',
  UNALLOCATED_RECEIPTS: '2100',
  STUDENT_WALLET_LIABILITY: '2200',
  REFUNDS_PAYABLE: '2300',
  FALLBACK_FEE_REVENUE: '4000',
} as const;

export interface InvoiceItemForRecognition {
  description: string;
  categoryId: string | null;
  revenueLedgerAccountId: string;
  amount: string | number;
}

export interface InvoiceCandidateForAllocation {
  invoiceId: string;
  invoiceNumber: string;
  studentId: string;
  status: InvoiceStatus;
  accountingStatus: AccountingStatus;
  recognitionJournalEntryId: string | null;
  balanceAmount: string;
  items: ReadonlyArray<{
    invoiceItemId: string;
    categoryId: string | null;
    billedAmount: string;
    alreadyAllocatedAmount: string;
  }>;
}

export interface AllocationLineInput {
  invoiceId: string;
  amount: string | number;
  items?: ReadonlyArray<{
    invoiceItemId: string;
    amount: string | number;
  }>;
}

export interface NormalizedAllocationItem {
  invoiceId: string;
  invoiceItemId: string;
  feeCategoryId: string | null;
  allocatedAmount: string;
  allocatedMinor: bigint;
}

export interface NormalizedInvoiceAllocation {
  invoiceId: string;
  invoiceNumber: string;
  allocatedAmount: string;
  allocatedMinor: bigint;
  categoryBreakdownStatus: 'complete' | 'unallocated';
  unallocatedCategoryAmount: string;
  items: NormalizedAllocationItem[];
}

export interface PaymentBalanceSummary {
  paymentAmount: string;
  allocatedAmount: string;
  unallocatedAmount: string;
  creditedToWalletAmount: string;
  refundedAmount: string;
  accountedTotal: string;
  varianceAmount: string;
  isBalanced: boolean;
}

/**
 * Deterministic UUID sort order to minimize PostgreSQL row-lock deadlocks across
 * multi-invoice payments and concurrent allocation attempts.
 */
export function sortIdsForDeterministicLocking(ids: ReadonlyArray<string>): string[] {
  return Array.from(new Set(ids)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export function computeRequestFingerprint(payload: unknown): string {
  const canonical = JSON.stringify(canonicalizeValue(payload));
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  if (value !== null && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(obj).sort()) {
      out[key] = canonicalizeValue(obj[key]);
    }
    return out;
  }
  return value;
}

export function computeInvoiceNextStatus(params: {
  nextPaidMinor: bigint;
  nextBalanceMinor: bigint;
  isPastDue: boolean;
}): InvoiceStatus {
  if (params.nextBalanceMinor <= 0n) {
    return 'paid';
  }
  if (params.nextPaidMinor <= 0n) {
    return params.isPastDue ? 'overdue' : 'unpaid';
  }
  return 'partial';
}

/**
 * Authoritative payment disposition conservation check:
 *   paymentAmount = allocatedAmount + unallocatedAmount + creditedToWalletAmount + refundedAmount
 * Uses BigInt minor units exclusively to eliminate floating-point drift.
 */
export function computePaymentBalanceSummary(params: {
  paymentAmount: string | number;
  allocatedAmount: string | number;
  unallocatedAmount: string | number;
  creditedToWalletAmount: string | number;
  refundedAmount: string | number;
}): PaymentBalanceSummary {
  const paymentMinor = toMinorUnits(params.paymentAmount);
  const allocatedMinor = toMinorUnits(params.allocatedAmount);
  const unallocatedMinor = toMinorUnits(params.unallocatedAmount);
  const walletMinor = toMinorUnits(params.creditedToWalletAmount);
  const refundedMinor = toMinorUnits(params.refundedAmount);

  const accountedMinor = allocatedMinor + unallocatedMinor + walletMinor + refundedMinor;
  const varianceMinor = paymentMinor - accountedMinor;

  return {
    paymentAmount: fromMinorUnits(paymentMinor),
    allocatedAmount: fromMinorUnits(allocatedMinor),
    unallocatedAmount: fromMinorUnits(unallocatedMinor),
    creditedToWalletAmount: fromMinorUnits(walletMinor),
    refundedAmount: fromMinorUnits(refundedMinor),
    accountedTotal: fromMinorUnits(accountedMinor),
    varianceAmount: fromMinorUnits(varianceMinor),
    isBalanced:
      paymentMinor > 0n &&
      allocatedMinor >= 0n &&
      unallocatedMinor >= 0n &&
      walletMinor >= 0n &&
      refundedMinor >= 0n &&
      varianceMinor === 0n,
  };
}

/**
 * Builds balanced double-entry journal lines for newly created invoice recognition:
 *   DR 1100 Student Accounts Receivable (total)
 *   CR Mapped revenue ledger account(s) (grouped cleanly by revenue account + fee category)
 */
export function buildInvoiceRecognitionLines(params: {
  studentId: string;
  invoiceNumber: string;
  receivableLedgerAccountId: string;
  items: ReadonlyArray<InvoiceItemForRecognition>;
}): { lines: JournalLineCandidate[]; totalAmount: string; totalMinor: bigint } {
  if (params.items.length === 0) {
    throw new AppError(400, 'INVALID_INVOICE_ITEMS', 'Invoice must contain at least one item for GL recognition.');
  }

  let totalMinor = 0n;
  const grouped = new Map<
    string,
    { ledgerAccountId: string; feeCategoryId: string | null; amountMinor: bigint; labels: string[] }
  >();

  for (const item of params.items) {
    const amountMinor = toMinorUnits(item.amount);
    if (amountMinor <= 0n) {
      throw new AppError(400, 'INVALID_INVOICE_AMOUNT', 'Invoice item amount must be greater than zero.');
    }
    totalMinor += amountMinor;
    const key = `${item.revenueLedgerAccountId}|${item.categoryId ?? ''}`;
    const existing = grouped.get(key);
    if (existing) {
      existing.amountMinor += amountMinor;
      if (existing.labels.length < 3) existing.labels.push(item.description);
    } else {
      grouped.set(key, {
        ledgerAccountId: item.revenueLedgerAccountId,
        feeCategoryId: item.categoryId,
        amountMinor,
        labels: [item.description],
      });
    }
  }

  const lines: JournalLineCandidate[] = [
    {
      ledgerAccountId: params.receivableLedgerAccountId,
      debitAmount: fromMinorUnits(totalMinor),
      creditAmount: '0.00',
      studentId: params.studentId,
      memo: `AR recognition for ${params.invoiceNumber}`,
    },
  ];

  // Deterministic ordering by account ID then category ID.
  const sortedEntries = Array.from(grouped.values()).sort((a, b) => {
    if (a.ledgerAccountId !== b.ledgerAccountId) {
      return a.ledgerAccountId < b.ledgerAccountId ? -1 : 1;
    }
    const ca = a.feeCategoryId ?? '';
    const cb = b.feeCategoryId ?? '';
    return ca < cb ? -1 : ca > cb ? 1 : 0;
  });

  for (const entry of sortedEntries) {
    lines.push({
      ledgerAccountId: entry.ledgerAccountId,
      debitAmount: '0.00',
      creditAmount: fromMinorUnits(entry.amountMinor),
      studentId: params.studentId,
      feeCategoryId: entry.feeCategoryId,
      memo: `Revenue (${params.invoiceNumber}): ${entry.labels.join(', ')}`.slice(0, 240),
    });
  }

  return { lines, totalAmount: fromMinorUnits(totalMinor), totalMinor };
}

/**
 * Payment confirmation journal:
 *   DR Selected Cash / Bank / MFS sub-account
 *   CR 2100 Unallocated Student Receipts
 */
export function buildPaymentConfirmationLines(params: {
  studentId: string;
  financialAccountId: string;
  financialAccountLedgerId: string;
  unallocatedReceiptsLedgerId: string;
  receiptNumber: string;
  paymentMethod: PaymentMethod;
  amount: string | number;
}): { lines: JournalLineCandidate[]; amount: string; amountMinor: bigint } {
  const amountMinor = toMinorUnits(params.amount);
  if (amountMinor <= 0n) {
    throw new AppError(400, 'INVALID_PAYMENT_AMOUNT', 'Payment amount must be greater than zero.');
  }
  const formatted = fromMinorUnits(amountMinor);
  return {
    amount: formatted,
    amountMinor,
    lines: [
      {
        ledgerAccountId: params.financialAccountLedgerId,
        debitAmount: formatted,
        creditAmount: '0.00',
        studentId: params.studentId,
        financialAccountId: params.financialAccountId,
        memo: `Payment receipt ${params.receiptNumber} (${params.paymentMethod})`,
      },
      {
        ledgerAccountId: params.unallocatedReceiptsLedgerId,
        debitAmount: '0.00',
        creditAmount: formatted,
        studentId: params.studentId,
        financialAccountId: params.financialAccountId,
        memo: `Unallocated student receipt ${params.receiptNumber}`,
      },
    ],
  };
}

/**
 * Allocation journal (ONLY for GL-recognized invoices with verified 1100 AR recognition!):
 *   DR 2100 Unallocated Student Receipts
 *   CR 1100 Student Accounts Receivable
 */
export function buildAllocationJournalLines(params: {
  studentId: string;
  receiptNumber: string;
  unallocatedReceiptsLedgerId: string;
  receivableLedgerAccountId: string;
  allocations: ReadonlyArray<{ invoiceNumber: string; allocatedAmount: string }>;
}): { lines: JournalLineCandidate[]; totalAmount: string; totalMinor: bigint } {
  if (params.allocations.length === 0) {
    throw new AppError(400, 'EMPTY_ALLOCATION', 'At least one invoice allocation is required.');
  }

  let totalMinor = 0n;
  const creditLines: JournalLineCandidate[] = [];

  for (const alloc of params.allocations) {
    const minor = toMinorUnits(alloc.allocatedAmount);
    if (minor <= 0n) {
      throw new AppError(400, 'INVALID_ALLOCATION_AMOUNT', 'Allocated amount must be greater than zero.');
    }
    totalMinor += minor;
    creditLines.push({
      ledgerAccountId: params.receivableLedgerAccountId,
      debitAmount: '0.00',
      creditAmount: fromMinorUnits(minor),
      studentId: params.studentId,
      memo: `Allocation from ${params.receiptNumber} to ${alloc.invoiceNumber}`,
    });
  }

  const totalAmount = fromMinorUnits(totalMinor);
  return {
    totalAmount,
    totalMinor,
    lines: [
      {
        ledgerAccountId: params.unallocatedReceiptsLedgerId,
        debitAmount: totalAmount,
        creditAmount: '0.00',
        studentId: params.studentId,
        memo: `Apply unallocated receipt ${params.receiptNumber} to student AR`,
      },
      ...creditLines,
    ],
  };
}

/**
 * Excess payment credited to student credit wallet:
 *   DR 2100 Unallocated Student Receipts
 *   CR 2200 Student Credit Wallet Liability
 */
export function buildExcessToWalletJournalLines(params: {
  studentId: string;
  receiptNumber: string;
  unallocatedReceiptsLedgerId: string;
  walletLiabilityLedgerId: string;
  amount: string | number;
}): { lines: JournalLineCandidate[]; amount: string; amountMinor: bigint } {
  const amountMinor = toMinorUnits(params.amount);
  if (amountMinor <= 0n) {
    throw new AppError(400, 'INVALID_WALLET_CREDIT_AMOUNT', 'Wallet credit amount must be greater than zero.');
  }
  const formatted = fromMinorUnits(amountMinor);
  return {
    amount: formatted,
    amountMinor,
    lines: [
      {
        ledgerAccountId: params.unallocatedReceiptsLedgerId,
        debitAmount: formatted,
        creditAmount: '0.00',
        studentId: params.studentId,
        memo: `Transfer excess receipt ${params.receiptNumber} to student wallet`,
      },
      {
        ledgerAccountId: params.walletLiabilityLedgerId,
        debitAmount: '0.00',
        creditAmount: formatted,
        studentId: params.studentId,
        memo: `Student credit wallet liability from ${params.receiptNumber}`,
      },
    ],
  };
}

/**
 * Validates multi-invoice and category-wise payment allocations strictly using BigInt minor units.
 *
 * Enforces:
 * - No duplicate invoice entries within one allocation request.
 * - Same-student ownership strictly enforced.
 * - Cancelled invoices rejected.
 * - Unrecognized legacy invoices rejected for GL-backed payment allocation (prevents negative AR 1100).
 * - Allocated amount > 0 and <= invoice outstanding balance.
 * - Total allocated <= available payment balance.
 * - Category-wise item allocations:
 *   - No duplicate item entries within an invoice allocation.
 *   - Every item must belong to its declared invoice.
 *   - Item allocation > 0 and <= remaining item balance (billed - already active allocated).
 *   - When explicit items are provided, SUM(items.amount) MUST equal invoice allocation amount.
 *   - When omitted: if the invoice has exactly 1 line item, safely attributes to that single verified item;
 *     if the invoice has multiple items, leaves categoryBreakdownStatus = 'unallocated' WITHOUT inventing
 *     FIFO or pro-rata categories.
 */
export function validateMultiInvoiceAllocations(params: {
  studentId: string;
  availableAmount: string | number;
  paymentAccountingStatus: AccountingStatus;
  requestedAllocations: ReadonlyArray<AllocationLineInput>;
  invoicesById: ReadonlyMap<string, InvoiceCandidateForAllocation>;
  requireItemBreakdownForMultiItem?: boolean;
}): {
  normalized: NormalizedInvoiceAllocation[];
  totalAllocatedMinor: bigint;
  totalAllocatedAmount: string;
  remainingUnallocatedMinor: bigint;
  remainingUnallocatedAmount: string;
} {
  const availableMinor = toMinorUnits(params.availableAmount);
  if (availableMinor < 0n) {
    throw new AppError(400, 'INVALID_AVAILABLE_AMOUNT', 'Available payment amount cannot be negative.');
  }

  const seenInvoices = new Set<string>();
  const normalized: NormalizedInvoiceAllocation[] = [];
  let totalAllocatedMinor = 0n;

  for (const req of params.requestedAllocations) {
    if (seenInvoices.has(req.invoiceId)) {
      throw new AppError(
        400,
        'DUPLICATE_INVOICE_ALLOCATION',
        `Invoice ${req.invoiceId} appears more than once in this allocation request.`,
      );
    }
    seenInvoices.add(req.invoiceId);

    const inv = params.invoicesById.get(req.invoiceId);
    if (!inv) {
      throw new AppError(404, 'INVOICE_NOT_FOUND', `Invoice ${req.invoiceId} does not exist.`);
    }
    if (inv.studentId !== params.studentId) {
      throw new AppError(
        403,
        'CROSS_STUDENT_ALLOCATION_FORBIDDEN',
        `Invoice ${inv.invoiceNumber} does not belong to the payment student.`,
      );
    }
    if (inv.status === 'cancelled') {
      throw new AppError(
        409,
        'INVOICE_CANCELLED',
        `Cannot allocate payment to cancelled invoice ${inv.invoiceNumber}.`,
      );
    }
    if (
      params.paymentAccountingStatus === 'gl_posted' &&
      (inv.accountingStatus !== 'gl_posted' || !inv.recognitionJournalEntryId)
    ) {
      throw new AppError(
        409,
        'LEGACY_INVOICE_UNRECOGNIZED',
        `Invoice ${inv.invoiceNumber} has no GL receivable recognition journal (${inv.accountingStatus}). Use the legacy single-invoice payment flow until legacy cutover.`,
      );
    }

    const allocMinor = toMinorUnits(req.amount);
    if (allocMinor <= 0n) {
      throw new AppError(
        400,
        'INVALID_ALLOCATION_AMOUNT',
        `Allocation amount for invoice ${inv.invoiceNumber} must be greater than zero.`,
      );
    }

    const invBalanceMinor = toMinorUnits(inv.balanceAmount);
    if (allocMinor > invBalanceMinor) {
      throw new AppError(
        409,
        'ALLOCATION_EXCEEDS_INVOICE_BALANCE',
        `Allocation (${fromMinorUnits(allocMinor)}) exceeds remaining balance (${fromMinorUnits(invBalanceMinor)}) for invoice ${inv.invoiceNumber}.`,
      );
    }

    const itemMap = new Map(inv.items.map((it) => [it.invoiceItemId, it]));
    const normalizedItems: NormalizedAllocationItem[] = [];
    let categoryBreakdownStatus: 'complete' | 'unallocated' = 'unallocated';
    let unallocatedCategoryMinor = allocMinor;

    if (req.items && req.items.length > 0) {
      const seenItems = new Set<string>();
      let itemSumMinor = 0n;

      for (const reqItem of req.items) {
        if (seenItems.has(reqItem.invoiceItemId)) {
          throw new AppError(
            400,
            'DUPLICATE_ITEM_ALLOCATION',
            `Invoice item ${reqItem.invoiceItemId} appears more than once in invoice ${inv.invoiceNumber}.`,
          );
        }
        seenItems.add(reqItem.invoiceItemId);

        const dbItem = itemMap.get(reqItem.invoiceItemId);
        if (!dbItem) {
          throw new AppError(
            400,
            'INVALID_INVOICE_ITEM',
            `Invoice item ${reqItem.invoiceItemId} does not belong to invoice ${inv.invoiceNumber}.`,
          );
        }

        const itemAllocMinor = toMinorUnits(reqItem.amount);
        if (itemAllocMinor <= 0n) {
          throw new AppError(
            400,
            'INVALID_ITEM_ALLOCATION_AMOUNT',
            `Item allocation amount on invoice ${inv.invoiceNumber} must be greater than zero.`,
          );
        }

        const billedMinor = toMinorUnits(dbItem.billedAmount);
        const alreadyMinor = toMinorUnits(dbItem.alreadyAllocatedAmount);
        const remainingItemMinor = billedMinor - alreadyMinor;
        if (itemAllocMinor > remainingItemMinor) {
          throw new AppError(
            409,
            'ITEM_ALLOCATION_EXCEEDS_BALANCE',
            `Item allocation (${fromMinorUnits(itemAllocMinor)}) exceeds remaining item balance (${fromMinorUnits(remainingItemMinor < 0n ? 0n : remainingItemMinor)}) on invoice ${inv.invoiceNumber}.`,
          );
        }

        itemSumMinor += itemAllocMinor;
        normalizedItems.push({
          invoiceId: inv.invoiceId,
          invoiceItemId: dbItem.invoiceItemId,
          feeCategoryId: dbItem.categoryId,
          allocatedAmount: fromMinorUnits(itemAllocMinor),
          allocatedMinor: itemAllocMinor,
        });
      }

      if (itemSumMinor !== allocMinor) {
        throw new AppError(
          400,
          'CATEGORY_ALLOCATION_SUM_MISMATCH',
          `Sum of category item allocations (${fromMinorUnits(itemSumMinor)}) must equal invoice allocation (${fromMinorUnits(allocMinor)}) for ${inv.invoiceNumber}.`,
        );
      }

      categoryBreakdownStatus = 'complete';
      unallocatedCategoryMinor = 0n;
    } else if (inv.items.length === 1) {
      // Single-item invoice has zero category ambiguity; attribute to that exact verified item.
      const onlyItem = inv.items[0]!;
      const billedMinor = toMinorUnits(onlyItem.billedAmount);
      const alreadyMinor = toMinorUnits(onlyItem.alreadyAllocatedAmount);
      const remainingItemMinor = billedMinor - alreadyMinor;
      if (allocMinor <= remainingItemMinor) {
        normalizedItems.push({
          invoiceId: inv.invoiceId,
          invoiceItemId: onlyItem.invoiceItemId,
          feeCategoryId: onlyItem.categoryId,
          allocatedAmount: fromMinorUnits(allocMinor),
          allocatedMinor: allocMinor,
        });
        categoryBreakdownStatus = 'complete';
        unallocatedCategoryMinor = 0n;
      } else if (params.requireItemBreakdownForMultiItem) {
        throw new AppError(
          409,
          'ITEM_ALLOCATION_EXCEEDS_BALANCE',
          `Allocation (${fromMinorUnits(allocMinor)}) exceeds remaining item balance (${fromMinorUnits(remainingItemMinor < 0n ? 0n : remainingItemMinor)}) on invoice ${inv.invoiceNumber}.`,
        );
      }
    } else if (params.requireItemBreakdownForMultiItem) {
      throw new AppError(
        400,
        'CATEGORY_BREAKDOWN_REQUIRED',
        `Invoice ${inv.invoiceNumber} has ${inv.items.length} line items. Provide explicit invoice item allocations summing to ${fromMinorUnits(allocMinor)} so categories are never guessed.`,
      );
    }

    totalAllocatedMinor += allocMinor;
    normalized.push({
      invoiceId: inv.invoiceId,
      invoiceNumber: inv.invoiceNumber,
      allocatedAmount: fromMinorUnits(allocMinor),
      allocatedMinor: allocMinor,
      categoryBreakdownStatus,
      unallocatedCategoryAmount: fromMinorUnits(unallocatedCategoryMinor),
      items: normalizedItems,
    });
  }

  if (totalAllocatedMinor > availableMinor) {
    throw new AppError(
      409,
      'ALLOCATION_EXCEEDS_PAYMENT',
      `Total allocations (${fromMinorUnits(totalAllocatedMinor)}) exceed available payment balance (${fromMinorUnits(availableMinor)}).`,
    );
  }

  const remainingUnallocatedMinor = availableMinor - totalAllocatedMinor;
  return {
    normalized,
    totalAllocatedMinor,
    totalAllocatedAmount: fromMinorUnits(totalAllocatedMinor),
    remainingUnallocatedMinor,
    remainingUnallocatedAmount: fromMinorUnits(remainingUnallocatedMinor),
  };
}
