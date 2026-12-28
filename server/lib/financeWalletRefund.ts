import { AppError } from './errors.ts';
import type { JournalLineCandidate } from './financeAccounting.ts';
import { SYSTEM_LEDGER_CODES } from './financePayments.ts';
import { fromMinorUnits, toMinorUnits } from './money.ts';

export const REFUND_SYSTEM_LEDGER_CODES = {
  ...SYSTEM_LEDGER_CODES,
  REFUNDS_PAYABLE: '2300',
  WAIVER_EXPENSE: '5900',
} as const;

export type WalletStatus = 'active' | 'frozen' | 'closed';
export type WalletTxType =
  | 'overpayment_credit'
  | 'manual_credit'
  | 'manual_debit'
  | 'invoice_application'
  | 'refund'
  | 'reversal';
export type WalletTxDirection = 'credit' | 'debit';
export type RefundSourceType = 'unallocated_payment' | 'payment_allocation' | 'wallet_credit';
export type RefundStatus = 'pending_approval' | 'approved' | 'paid' | 'rejected' | 'cancelled';

export type FinancePart5Action =
  | 'wallet.read'
  | 'wallet.freeze'
  | 'wallet.adjust.request'
  | 'wallet.adjust.approve'
  | 'wallet.apply'
  | 'wallet.refund.request'
  | 'wallet.refund.approve'
  | 'wallet.refund.execute'
  | 'finance.refund.request'
  | 'finance.refund.approve'
  | 'finance.refund.execute'
  | 'finance.payment.reverse.request'
  | 'finance.payment.reverse.approve'
  | 'finance.payment.reverse.execute';

/**
 * Dual-key RBAC mapping: honors exact granular permission codes AND existing
 * DB-seeded permissions from migrations 008/014 (no new migration required).
 */
const LEGACY_PERMISSION_EQUIVALENTS: Readonly<Record<FinancePart5Action, ReadonlyArray<string>>> = {
  'wallet.read': ['finance.read'],
  'wallet.freeze': ['finance.accounts.manage', 'finance.payments.refund'],
  'wallet.adjust.request': ['finance.approvals.request', 'finance.payments.record'],
  'wallet.adjust.approve': ['finance.approvals.decide'],
  'wallet.apply': ['finance.payments.record'],
  'wallet.refund.request': ['finance.approvals.request', 'finance.payments.refund'],
  'wallet.refund.approve': ['finance.approvals.decide'],
  'wallet.refund.execute': ['finance.payments.refund', 'finance.accounts.manage'],
  'finance.refund.request': ['finance.approvals.request', 'finance.payments.refund'],
  'finance.refund.approve': ['finance.approvals.decide'],
  'finance.refund.execute': ['finance.payments.refund', 'finance.accounts.manage'],
  'finance.payment.reverse.request': ['finance.approvals.request', 'finance.payments.refund'],
  'finance.payment.reverse.approve': ['finance.approvals.decide'],
  'finance.payment.reverse.execute': ['finance.approvals.decide', 'finance.payments.refund'],
};

export function hasPart5Permission(
  role: string,
  permissions: ReadonlyArray<string>,
  action: FinancePart5Action,
): boolean {
  const isFamily = role === 'student' || role === 'parent';
  if (isFamily) {
    // Family accounts may only read their own wallet; ownership is enforced separately.
    return action === 'wallet.read' && permissions.includes('finance.read');
  }
  if (role === 'admin') return true;
  if (permissions.includes(action)) return true;
  return LEGACY_PERMISSION_EQUIVALENTS[action].some((eq) => permissions.includes(eq));
}

export function buildRefundSequenceKey(isoDate: string): { key: string; year: string } {
  const year = /^\d{4}/.test(isoDate) ? isoDate.slice(0, 4) : String(new Date().getUTCFullYear());
  return { key: `RFD:${year}`, year };
}

export function formatRefundNumber(year: string, sequenceValue: number): string {
  if (!Number.isInteger(sequenceValue) || sequenceValue <= 0) {
    throw new AppError(500, 'INVALID_REFUND_SEQUENCE', 'Refund sequence value must be a positive integer.');
  }
  return `RFD-${year}-${String(sequenceValue).padStart(6, '0')}`;
}

/**
 * Authoritative wallet balance calculation strictly from immutable signed transactions.
 * Credits are positive; debits are negative. Never relies on a mutable balance column.
 */
export function computeWalletBalanceFromTransactions(
  signedAmounts: ReadonlyArray<string | number>,
): string {
  let minor = 0n;
  for (const raw of signedAmounts) {
    minor += toMinorUnits(raw);
  }
  return fromMinorUnits(minor);
}

/**
 * Validates that a wallet debit (application, manual debit, refund, or credit reversal)
 * will not make the derived wallet balance negative and that the wallet is active.
 */
export function assertWalletCanDebit(params: {
  walletStatus: WalletStatus;
  derivedBalance: string | number;
  debitMagnitude: string | number;
  actionLabel?: string;
}): { currentMinor: bigint; debitMinor: bigint; nextBalance: string } {
  const label = params.actionLabel ?? 'debit';
  if (params.walletStatus === 'frozen') {
    throw new AppError(409, 'WALLET_FROZEN', `Cannot perform ${label}: student credit wallet is frozen.`);
  }
  if (params.walletStatus === 'closed') {
    throw new AppError(409, 'WALLET_CLOSED', `Cannot perform ${label}: student credit wallet is closed.`);
  }
  const currentMinor = toMinorUnits(params.derivedBalance);
  const debitMinor = toMinorUnits(params.debitMagnitude);
  if (debitMinor <= 0n) {
    throw new AppError(400, 'INVALID_AMOUNT', `${label} amount must be greater than zero.`);
  }
  if (debitMinor > currentMinor) {
    throw new AppError(
      409,
      'INSUFFICIENT_WALLET_BALANCE',
      `Insufficient wallet balance (${fromMinorUnits(currentMinor)}) for ${label} of ${fromMinorUnits(debitMinor)}.`,
    );
  }
  return {
    currentMinor,
    debitMinor,
    nextBalance: fromMinorUnits(currentMinor - debitMinor),
  };
}

/**
 * Validates a wallet application to a specific invoice (same student, eligible status, GL isolation,
 * within both derived wallet balance and server-computed invoice balance).
 */
export function validateWalletInvoiceApplication(params: {
  walletStudentId: string;
  walletStatus: WalletStatus;
  walletBalance: string | number;
  invoiceStudentId: string;
  invoiceStatus: string;
  invoiceAccountingStatus: string;
  invoiceBalanceAmount: string | number;
  applyAmount: string | number;
}): { applyAmount: string; nextWalletBalance: string; nextInvoiceBalance: string } {
  if (params.walletStudentId !== params.invoiceStudentId) {
    throw new AppError(
      403,
      'CROSS_STUDENT_WALLET_APPLICATION',
      'Wallet credit can only be applied to invoices belonging to the same student.',
    );
  }
  if (params.invoiceStatus === 'cancelled') {
    throw new AppError(409, 'INVOICE_CANCELLED', 'Cannot apply wallet credit to a cancelled invoice.');
  }
  if (params.invoiceStatus === 'paid') {
    throw new AppError(409, 'INVOICE_ALREADY_PAID', 'This invoice is already fully paid.');
  }
  if (params.invoiceAccountingStatus !== 'gl_posted') {
    throw new AppError(
      409,
      'LEGACY_INVOICE_GL_MISMATCH',
      'Wallet credit can only be applied to GL-recognized invoices to preserve legacy accounting isolation.',
    );
  }

  const walletCheck = assertWalletCanDebit({
    walletStatus: params.walletStatus,
    derivedBalance: params.walletBalance,
    debitMagnitude: params.applyAmount,
    actionLabel: 'wallet application',
  });
  const invBalanceMinor = toMinorUnits(params.invoiceBalanceAmount);
  if (walletCheck.debitMinor > invBalanceMinor) {
    throw new AppError(
      409,
      'APPLICATION_EXCEEDS_INVOICE_BALANCE',
      `Application amount (${fromMinorUnits(walletCheck.debitMinor)}) exceeds invoice outstanding balance (${fromMinorUnits(invBalanceMinor)}).`,
    );
  }

  return {
    applyAmount: fromMinorUnits(walletCheck.debitMinor),
    nextWalletBalance: walletCheck.nextBalance,
    nextInvoiceBalance: fromMinorUnits(invBalanceMinor - walletCheck.debitMinor),
  };
}

/**
 * Computes how much of a refund source remains eligible to request/approve,
 * subtracting ALL existing pending_approval, approved, and paid refunds referencing that source.
 */
export function computeRefundSourceAvailability(params: {
  sourceType: RefundSourceType;
  grossAvailableAmount: string | number;
  existingCommittedRefundAmounts: ReadonlyArray<string | number>;
  requestedAmount: string | number;
}): {
  grossAmount: string;
  alreadyCommitted: string;
  remainingAvailable: string;
  requestedAmount: string;
} {
  const grossMinor = toMinorUnits(params.grossAvailableAmount);
  let committedMinor = 0n;
  for (const raw of params.existingCommittedRefundAmounts) {
    committedMinor += toMinorUnits(raw);
  }
  const requestedMinor = toMinorUnits(params.requestedAmount);
  if (requestedMinor <= 0n) {
    throw new AppError(400, 'INVALID_REFUND_AMOUNT', 'Refund amount must be greater than zero.');
  }
  const remainingMinor = grossMinor > committedMinor ? grossMinor - committedMinor : 0n;
  if (requestedMinor > remainingMinor) {
    throw new AppError(
      409,
      'REFUND_EXCEEDS_AVAILABLE',
      `Requested refund (${fromMinorUnits(requestedMinor)}) exceeds available refundable ${params.sourceType} balance (${fromMinorUnits(remainingMinor)}).`,
    );
  }
  return {
    grossAmount: fromMinorUnits(grossMinor),
    alreadyCommitted: fromMinorUnits(committedMinor),
    remainingAvailable: fromMinorUnits(remainingMinor),
    requestedAmount: fromMinorUnits(requestedMinor),
  };
}

/**
 * Computes complete payment disposition summary for refund source validation.
 */
export function computePaymentRefundDispositionSummary(params: {
  paymentAmount: string | number;
  activeAllocatedAmount: string | number;
  unallocatedAmount: string | number;
  creditedToWalletAmount: string | number;
  previousPaidRefundAmount: string | number;
  pendingOrApprovedRefundAmount: string | number;
  isReversed: boolean;
}) {
  const payMinor = toMinorUnits(params.paymentAmount);
  const allocMinor = toMinorUnits(params.activeAllocatedAmount);
  const unallocMinor = toMinorUnits(params.unallocatedAmount);
  const walletMinor = toMinorUnits(params.creditedToWalletAmount);
  const paidRefMinor = toMinorUnits(params.previousPaidRefundAmount);
  const pendingRefMinor = toMinorUnits(params.pendingOrApprovedRefundAmount);
  const remainingRefundableMinor = params.isReversed
    ? 0n
    : payMinor > paidRefMinor + pendingRefMinor
      ? payMinor - paidRefMinor - pendingRefMinor
      : 0n;

  return {
    paymentAmount: fromMinorUnits(payMinor),
    allocatedAmount: fromMinorUnits(allocMinor),
    unallocatedAmount: fromMinorUnits(unallocMinor),
    creditedToWalletAmount: fromMinorUnits(walletMinor),
    previousPaidRefunds: fromMinorUnits(paidRefMinor),
    pendingOrApprovedRefunds: fromMinorUnits(pendingRefMinor),
    reversedAmount: params.isReversed ? fromMinorUnits(payMinor) : '0.00',
    remainingRefundableAmount: fromMinorUnits(remainingRefundableMinor),
  };
}

// =============================================================================
// BALANCED JOURNAL LINE BUILDERS (WALLET, REFUNDS, WAIVERS)
// =============================================================================

/** DR 2200 Student Credit Wallet Liability / CR 1100 Student Accounts Receivable */
export function buildWalletApplicationJournalLines(params: {
  studentId: string;
  invoiceNumber: string;
  walletLiabilityLedgerId: string;
  receivableLedgerId: string;
  amount: string | number;
}): { lines: JournalLineCandidate[]; totalAmount: string } {
  const minor = toMinorUnits(params.amount);
  if (minor <= 0n) {
    throw new AppError(400, 'INVALID_AMOUNT', 'Wallet application amount must be greater than zero.');
  }
  const formatted = fromMinorUnits(minor);
  return {
    totalAmount: formatted,
    lines: [
      {
        ledgerAccountId: params.walletLiabilityLedgerId,
        debitAmount: formatted,
        creditAmount: '0.00',
        studentId: params.studentId,
        memo: `Wallet credit applied to ${params.invoiceNumber}`.slice(0, 240),
      },
      {
        ledgerAccountId: params.receivableLedgerId,
        debitAmount: '0.00',
        creditAmount: formatted,
        studentId: params.studentId,
        memo: `Receivable settled from wallet for ${params.invoiceNumber}`.slice(0, 240),
      },
    ],
  };
}

/**
 * Manual wallet adjustment journal using an EXPLICIT verified counterpart ledger account.
 * Never invents a revenue or expense account.
 */
export function buildWalletManualAdjustmentJournalLines(params: {
  studentId: string;
  direction: 'credit' | 'debit';
  walletLiabilityLedgerId: string;
  counterpartLedgerId: string;
  amount: string | number;
  reason: string;
}): { lines: JournalLineCandidate[]; totalAmount: string } {
  const minor = toMinorUnits(params.amount);
  if (minor <= 0n) {
    throw new AppError(400, 'INVALID_AMOUNT', 'Adjustment amount must be greater than zero.');
  }
  if (!params.counterpartLedgerId) {
    throw new AppError(
      400,
      'COUNTERPART_LEDGER_REQUIRED',
      'Manual wallet adjustments require an explicit verified counterpart ledger account.',
    );
  }
  if (params.counterpartLedgerId === params.walletLiabilityLedgerId) {
    throw new AppError(
      400,
      'INVALID_COUNTERPART_ACCOUNT',
      'Counterpart ledger account cannot be the wallet liability control account itself.',
    );
  }
  const formatted = fromMinorUnits(minor);
  const memo = `Manual wallet ${params.direction}: ${params.reason}`.slice(0, 240);
  if (params.direction === 'credit') {
    return {
      totalAmount: formatted,
      lines: [
        {
          ledgerAccountId: params.counterpartLedgerId,
          debitAmount: formatted,
          creditAmount: '0.00',
          studentId: params.studentId,
          memo,
        },
        {
          ledgerAccountId: params.walletLiabilityLedgerId,
          debitAmount: '0.00',
          creditAmount: formatted,
          studentId: params.studentId,
          memo,
        },
      ],
    };
  }
  return {
    totalAmount: formatted,
    lines: [
      {
        ledgerAccountId: params.walletLiabilityLedgerId,
        debitAmount: formatted,
        creditAmount: '0.00',
        studentId: params.studentId,
        memo,
      },
      {
        ledgerAccountId: params.counterpartLedgerId,
        debitAmount: '0.00',
        creditAmount: formatted,
        studentId: params.studentId,
        memo,
      },
    ],
  };
}

/**
 * Refund accrual journal at maker/checker approval time (reserves Refunds Payable 2300):
 * - unallocated_payment: DR 2100 / CR 2300
 * - wallet_credit:       DR 2200 / CR 2300
 * - payment_allocation:  DR 1100 / CR 2300
 */
export function buildRefundAccrualJournalLines(params: {
  sourceType: RefundSourceType;
  studentId: string;
  refundNumber: string;
  debitLedgerAccountId: string;
  refundsPayableLedgerId: string;
  amount: string | number;
}): { lines: JournalLineCandidate[]; totalAmount: string } {
  const minor = toMinorUnits(params.amount);
  if (minor <= 0n) {
    throw new AppError(400, 'INVALID_REFUND_AMOUNT', 'Refund amount must be greater than zero.');
  }
  const formatted = fromMinorUnits(minor);
  const label =
    params.sourceType === 'wallet_credit'
      ? 'Wallet liability moved to Refunds Payable'
      : params.sourceType === 'unallocated_payment'
        ? 'Unallocated receipt moved to Refunds Payable'
        : 'Allocated receivable restored for refund payable';

  return {
    totalAmount: formatted,
    lines: [
      {
        ledgerAccountId: params.debitLedgerAccountId,
        debitAmount: formatted,
        creditAmount: '0.00',
        studentId: params.studentId,
        memo: `${label} (${params.refundNumber})`.slice(0, 240),
      },
      {
        ledgerAccountId: params.refundsPayableLedgerId,
        debitAmount: '0.00',
        creditAmount: formatted,
        studentId: params.studentId,
        memo: `Refund approved payable ${params.refundNumber}`.slice(0, 240),
      },
    ],
  };
}

/**
 * Refund payout execution journal:
 * DR 2300 Refunds Payable / CR selected Cash/Bank/MFS ledger account.
 */
export function buildRefundPayoutJournalLines(params: {
  studentId: string;
  refundNumber: string;
  financialAccountId: string;
  financialAccountLedgerId: string;
  refundsPayableLedgerId: string;
  amount: string | number;
}): { lines: JournalLineCandidate[]; totalAmount: string } {
  const minor = toMinorUnits(params.amount);
  if (minor <= 0n) {
    throw new AppError(400, 'INVALID_REFUND_AMOUNT', 'Refund payout amount must be greater than zero.');
  }
  const formatted = fromMinorUnits(minor);
  return {
    totalAmount: formatted,
    lines: [
      {
        ledgerAccountId: params.refundsPayableLedgerId,
        debitAmount: formatted,
        creditAmount: '0.00',
        studentId: params.studentId,
        memo: `Refund payout settled ${params.refundNumber}`.slice(0, 240),
      },
      {
        ledgerAccountId: params.financialAccountLedgerId,
        debitAmount: '0.00',
        creditAmount: formatted,
        studentId: params.studentId,
        financialAccountId: params.financialAccountId,
        memo: `Refund cash/bank/MFS outflow ${params.refundNumber}`.slice(0, 240),
      },
    ],
  };
}

/**
 * Waiver journal for GL-recognized invoice:
 * DR 5900 Fee Waivers & Scholarships / CR 1100 Student Accounts Receivable.
 */
export function buildWaiverJournalLines(params: {
  studentId: string;
  invoiceNumber: string;
  waiverExpenseLedgerId: string;
  receivableLedgerId: string;
  amount: string | number;
  waiverType: string;
}): { lines: JournalLineCandidate[]; totalAmount: string } {
  const minor = toMinorUnits(params.amount);
  if (minor <= 0n) {
    throw new AppError(400, 'INVALID_WAIVER_AMOUNT', 'Waiver amount must be greater than zero.');
  }
  const formatted = fromMinorUnits(minor);
  return {
    totalAmount: formatted,
    lines: [
      {
        ledgerAccountId: params.waiverExpenseLedgerId,
        debitAmount: formatted,
        creditAmount: '0.00',
        studentId: params.studentId,
        memo: `Approved ${params.waiverType} waiver for ${params.invoiceNumber}`.slice(0, 240),
      },
      {
        ledgerAccountId: params.receivableLedgerId,
        debitAmount: '0.00',
        creditAmount: formatted,
        studentId: params.studentId,
        memo: `AR reduced by ${params.waiverType} waiver on ${params.invoiceNumber}`.slice(0, 240),
      },
    ],
  };
}
