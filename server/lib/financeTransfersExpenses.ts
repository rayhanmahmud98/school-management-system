import crypto from 'node:crypto';
import type {
  AccountTransferStatus,
  ExpenseVoucherStatus,
} from '../../shared/schemas/finance.ts';
import { AppError } from './errors.ts';
import type { JournalLineCandidate } from './financeAccounting.ts';
import { fromMinorUnits, toMinorUnits } from './money.ts';

export const MAX_EXPENSE_ATTACHMENT_BYTES = 8 * 1024 * 1024; // 8 MB (matches migration 016 CHECK)

export type Stage6dPermission =
  | 'finance.transfers.read'
  | 'finance.transfers.create'
  | 'finance.transfers.approve'
  | 'finance.transfers.execute'
  | 'finance.transfers.reverse'
  | 'finance.expenses.categories.manage'
  | 'finance.expenses.read'
  | 'finance.expenses.create'
  | 'finance.expenses.approve'
  | 'finance.expenses.pay'
  | 'finance.expenses.reverse'
  | 'finance.expenses.attachments.read'
  | 'finance.expenses.attachments.manage'
  | 'finance.expenses.reports.read';

const PERMISSION_FALLBACKS: Readonly<Record<Stage6dPermission, ReadonlyArray<string>>> = {
  'finance.transfers.read': ['finance.accounts.read', 'finance.reports.read'],
  'finance.transfers.create': ['finance.approvals.request'],
  'finance.transfers.approve': ['finance.approvals.decide'],
  'finance.transfers.execute': ['finance.accounts.manage'],
  'finance.transfers.reverse': ['finance.approvals.request', 'finance.approvals.decide'],
  'finance.expenses.categories.manage': ['finance.settings.manage'],
  'finance.expenses.read': ['finance.reports.read'],
  'finance.expenses.create': ['finance.approvals.request'],
  'finance.expenses.approve': ['finance.approvals.decide'],
  'finance.expenses.pay': ['finance.accounts.manage'],
  'finance.expenses.reverse': ['finance.approvals.request', 'finance.approvals.decide'],
  'finance.expenses.attachments.read': ['finance.reports.read'],
  'finance.expenses.attachments.manage': ['finance.approvals.request'],
  'finance.expenses.reports.read': ['finance.reports.read'],
};

/**
 * Checks Stage 6D RBAC permissions. Family accounts (student/parent) are unconditionally denied.
 * Note: This NEVER bypasses maker/checker self-approval checks, which always execute first.
 */
export function hasStage6dPermission(
  role: string,
  permissions: ReadonlyArray<string>,
  action: Stage6dPermission,
): boolean {
  if (role === 'student' || role === 'parent') return false;
  if (role === 'admin') return true;
  if (permissions.includes(action)) return true;
  return PERMISSION_FALLBACKS[action].some((eq) => permissions.includes(eq));
}

export function buildStage6dSequenceKey(prefix: 'TRF' | 'EXP', isoDate: string): { key: string; year: string } {
  const year = /^\d{4}/.test(isoDate) ? isoDate.slice(0, 4) : String(new Date().getUTCFullYear());
  return { key: `${prefix}:${year}`, year };
}

export function formatStage6dNumber(prefix: 'TRF' | 'EXP', year: string, sequenceValue: number): string {
  if (!Number.isInteger(sequenceValue) || sequenceValue <= 0) {
    throw new AppError(500, 'INVALID_SEQUENCE', `Sequence value for ${prefix} must be a positive integer.`);
  }
  return `${prefix}-${year}-${String(sequenceValue).padStart(6, '0')}`;
}

export function sortAccountIdsForLocking(firstId: string, secondId: string): [string, string] {
  return firstId <= secondId ? [firstId, secondId] : [secondId, firstId];
}

export function computeSha256Hex(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

export function validateTransferInput(params: {
  sourceAccountId: string;
  destinationAccountId: string;
  sourceStatus: string;
  destinationStatus: string;
  amount: string | number;
  reason: string;
}): { amountFormatted: string; amountMinor: bigint } {
  if (params.sourceAccountId === params.destinationAccountId) {
    throw new AppError(
      400,
      'SAME_TRANSFER_ACCOUNTS',
      'Source and destination financial accounts must be different.',
    );
  }
  if (params.sourceStatus !== 'active') {
    throw new AppError(
      409,
      'SOURCE_ACCOUNT_INACTIVE',
      'Transfers are only permitted from an active source financial account.',
    );
  }
  if (params.destinationStatus !== 'active') {
    throw new AppError(
      409,
      'DESTINATION_ACCOUNT_INACTIVE',
      'Transfers are only permitted to an active destination financial account.',
    );
  }
  const amountMinor = toMinorUnits(params.amount);
  if (amountMinor <= 0n) {
    throw new AppError(400, 'INVALID_TRANSFER_AMOUNT', 'Transfer amount must be greater than zero.');
  }
  if (!params.reason || params.reason.trim().length < 3) {
    throw new AppError(400, 'TRANSFER_REASON_REQUIRED', 'A transfer reason of at least 3 characters is required.');
  }
  return { amountFormatted: fromMinorUnits(amountMinor), amountMinor };
}

/**
 * Validates whether a financial account can absorb an outflow under its allow_negative_balance policy.
 * `currentBalance` MUST come strictly from SUM(financial_account_transactions.amount).
 */
export function assertAccountCanOutflow(params: {
  accountCode: string;
  accountStatus: string;
  currentBalance: string | number;
  outflowAmount: string | number;
  allowNegativeBalance: boolean;
  actionLabel: string;
}): { currentMinor: bigint; outflowMinor: bigint; nextBalance: string; wentNegative: boolean } {
  if (params.accountStatus !== 'active') {
    throw new AppError(
      409,
      'FINANCIAL_ACCOUNT_INACTIVE',
      `Financial account ${params.accountCode} is ${params.accountStatus} and cannot process ${params.actionLabel}.`,
    );
  }
  const currentMinor = toMinorUnits(params.currentBalance);
  const outflowMinor = toMinorUnits(params.outflowAmount);
  if (outflowMinor <= 0n) {
    throw new AppError(400, 'INVALID_AMOUNT', `${params.actionLabel} amount must be greater than zero.`);
  }
  const nextMinor = currentMinor - outflowMinor;
  if (nextMinor < 0n && !params.allowNegativeBalance) {
    throw new AppError(
      409,
      'INSUFFICIENT_ACCOUNT_BALANCE',
      `Insufficient balance in account ${params.accountCode} (${fromMinorUnits(currentMinor)}) for ${params.actionLabel} of ${fromMinorUnits(outflowMinor)}. Negative balance is disabled on this account.`,
    );
  }
  return {
    currentMinor,
    outflowMinor,
    nextBalance: fromMinorUnits(nextMinor),
    wentNegative: nextMinor < 0n,
  };
}

export function assertExpenseCategoryLedgerEligible(account: {
  code: string;
  accountType: string;
  isControlAccount: boolean;
  isActive: boolean;
}): void {
  if (account.accountType !== 'expense') {
    throw new AppError(
      400,
      'INVALID_EXPENSE_LEDGER_ACCOUNT',
      `Ledger account ${account.code} has type "${account.accountType}". Expense categories must map to an expense account.`,
    );
  }
  if (account.isControlAccount) {
    throw new AppError(
      400,
      'CONTROL_ACCOUNT_FORBIDDEN',
      `Ledger account ${account.code} is a control account and cannot be mapped to an expense category.`,
    );
  }
  if (!account.isActive) {
    throw new AppError(
      409,
      'LEDGER_ACCOUNT_INACTIVE',
      `Ledger account ${account.code} is inactive and cannot be mapped to an expense category.`,
    );
  }
}

const TRANSFER_TRANSITIONS: Readonly<Record<AccountTransferStatus, ReadonlyArray<AccountTransferStatus>>> = {
  pending_approval: ['executed', 'rejected', 'cancelled'],
  executed: ['reversed'],
  rejected: [],
  cancelled: [],
  reversed: [],
};

export function assertTransferStatusTransition(
  current: AccountTransferStatus,
  next: AccountTransferStatus,
): void {
  if (!TRANSFER_TRANSITIONS[current].includes(next)) {
    throw new AppError(
      409,
      'INVALID_TRANSFER_STATUS_TRANSITION',
      `Account transfer cannot transition from "${current}" to "${next}".`,
    );
  }
}

const VOUCHER_TRANSITIONS: Readonly<Record<ExpenseVoucherStatus, ReadonlyArray<ExpenseVoucherStatus>>> = {
  draft: ['draft', 'pending_approval', 'cancelled'],
  pending_approval: ['approved', 'rejected', 'cancelled'],
  approved: ['paid', 'cancelled'],
  paid: ['reversed'],
  rejected: [],
  cancelled: [],
  reversed: [],
};

export function assertVoucherStatusTransition(
  current: ExpenseVoucherStatus,
  next: ExpenseVoucherStatus,
): void {
  if (!VOUCHER_TRANSITIONS[current].includes(next)) {
    throw new AppError(
      409,
      'INVALID_VOUCHER_STATUS_TRANSITION',
      `Expense voucher cannot transition from "${current}" to "${next}".`,
    );
  }
}

/**
 * Balanced double-entry lines for an institutional account transfer:
 *   DR Destination financial account ledger (asset)
 *   CR Source financial account ledger (asset)
 * Never touches revenue or expense accounts.
 */
export function buildAccountTransferJournalLines(params: {
  transferNumber: string;
  sourceAccountId: string;
  sourceAccountCode: string;
  sourceLedgerAccountId: string;
  destinationAccountId: string;
  destinationAccountCode: string;
  destinationLedgerAccountId: string;
  amount: string | number;
}): { lines: JournalLineCandidate[]; amountFormatted: string } {
  if (params.sourceAccountId === params.destinationAccountId) {
    throw new AppError(400, 'SAME_TRANSFER_ACCOUNTS', 'Source and destination accounts must differ.');
  }
  const amountMinor = toMinorUnits(params.amount);
  if (amountMinor <= 0n) {
    throw new AppError(400, 'INVALID_TRANSFER_AMOUNT', 'Transfer amount must be greater than zero.');
  }
  const formatted = fromMinorUnits(amountMinor);
  return {
    amountFormatted: formatted,
    lines: [
      {
        ledgerAccountId: params.destinationLedgerAccountId,
        debitAmount: formatted,
        creditAmount: '0.00',
        financialAccountId: params.destinationAccountId,
        memo: `Transfer ${params.transferNumber} in from ${params.sourceAccountCode}`.slice(0, 240),
      },
      {
        ledgerAccountId: params.sourceLedgerAccountId,
        debitAmount: '0.00',
        creditAmount: formatted,
        financialAccountId: params.sourceAccountId,
        memo: `Transfer ${params.transferNumber} out to ${params.destinationAccountCode}`.slice(0, 240),
      },
    ],
  };
}

/**
 * Balanced double-entry lines for paying an approved expense voucher:
 *   DR Expense category mapped ledger account (expense_category_id attached)
 *   CR Selected cash/bank/MFS financial account ledger (asset)
 */
export function buildExpensePaymentJournalLines(params: {
  voucherNumber: string;
  categoryId: string;
  categoryName: string;
  expenseLedgerAccountId: string;
  financialAccountId: string;
  financialAccountCode: string;
  financialAccountLedgerId: string;
  payeeName: string;
  amount: string | number;
}): { lines: JournalLineCandidate[]; amountFormatted: string } {
  const amountMinor = toMinorUnits(params.amount);
  if (amountMinor <= 0n) {
    throw new AppError(400, 'INVALID_EXPENSE_AMOUNT', 'Expense amount must be greater than zero.');
  }
  const formatted = fromMinorUnits(amountMinor);
  return {
    amountFormatted: formatted,
    lines: [
      {
        ledgerAccountId: params.expenseLedgerAccountId,
        debitAmount: formatted,
        creditAmount: '0.00',
        expenseCategoryId: params.categoryId,
        memo: `Expense ${params.voucherNumber} (${params.categoryName}) - ${params.payeeName}`.slice(0, 240),
      },
      {
        ledgerAccountId: params.financialAccountLedgerId,
        debitAmount: '0.00',
        creditAmount: formatted,
        financialAccountId: params.financialAccountId,
        memo: `Expense payout ${params.voucherNumber} from ${params.financialAccountCode}`.slice(0, 240),
      },
    ],
  };
}
