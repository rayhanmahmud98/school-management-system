import crypto from 'node:crypto';
import type { AccountType, FiscalPeriodStatus, NormalBalance } from '../../shared/schemas/finance.ts';
import { AppError } from './errors.ts';
import { fromMinorUnits, toMinorUnits } from './money.ts';

export const DEFAULT_FISCAL_TIMEZONE = 'Asia/Dhaka';

export const PARENT_CONTROL_ACCOUNT_BY_TYPE: Readonly<Record<'cash' | 'bank' | 'mfs', string>> = {
  cash: '1000',
  bank: '1010',
  mfs: '1020',
};

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

export interface GeneratedFiscalPeriod {
  code: string;
  name: string;
  fiscalYearLabel: string;
  fiscalYearStartYear: number;
  periodNumber: number;
  startDate: string;
  endDate: string;
  timezone: string;
}

export function normalizeNormalBalance(accountType: AccountType): NormalBalance {
  return accountType === 'asset' || accountType === 'expense' ? 'debit' : 'credit';
}

function daysInMonthUtc(year: number, month1To12: number): number {
  return new Date(Date.UTC(year, month1To12, 0)).getUTCDate();
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/**
 * Generates the 12 monthly fiscal periods for the approved 1 July - 30 June financial year.
 * Independent of academic-year boundaries; default timezone Asia/Dhaka.
 */
export function generateFiscalYearPeriods(
  startYear: number,
  timezone: string = DEFAULT_FISCAL_TIMEZONE,
): GeneratedFiscalPeriod[] {
  if (!Number.isInteger(startYear) || startYear < 1970 || startYear > 2200) {
    throw new AppError(400, 'INVALID_FISCAL_YEAR', 'Fiscal start year must be an integer between 1970 and 2200.');
  }
  const endYearShort = String(startYear + 1).slice(-2);
  const fiscalYearLabel = `FY ${startYear}-${endYearShort}`;
  const periods: GeneratedFiscalPeriod[] = [];

  for (let periodNumber = 1; periodNumber <= 12; periodNumber += 1) {
    // Period 1 = July (month 7) of startYear; Period 12 = June (month 6) of startYear + 1.
    const monthOffset = 6 + (periodNumber - 1);
    const year = monthOffset < 12 ? startYear : startYear + 1;
    const month = (monthOffset % 12) + 1;
    const lastDay = daysInMonthUtc(year, month);
    const code = `${year}-${pad2(month)}`;
    const monthName = MONTH_NAMES[month - 1]!;
    periods.push({
      code,
      name: `${monthName} ${year} (${fiscalYearLabel})`,
      fiscalYearLabel,
      fiscalYearStartYear: startYear,
      periodNumber,
      startDate: `${year}-${pad2(month)}-01`,
      endDate: `${year}-${pad2(month)}-${pad2(lastDay)}`,
      timezone: timezone.trim() || DEFAULT_FISCAL_TIMEZONE,
    });
  }

  return periods;
}

export function doDateRangesOverlap(
  aStart: string,
  aEnd: string,
  bStart: string,
  bEnd: string,
): boolean {
  return aStart <= bEnd && aEnd >= bStart;
}

export function assertFiscalPeriodPostable(
  status: FiscalPeriodStatus,
  allowSoftClosedOverride: boolean,
  periodCode?: string,
): void {
  const label = periodCode ? ` (${periodCode})` : '';
  if (status === 'closed') {
    throw new AppError(
      409,
      'FISCAL_PERIOD_CLOSED',
      `Fiscal period${label} is closed and cannot accept new journal entries.`,
    );
  }
  if (status === 'soft_closed' && !allowSoftClosedOverride) {
    throw new AppError(
      403,
      'FISCAL_PERIOD_SOFT_CLOSED',
      `Fiscal period${label} is soft-closed. Override permission is required to post entries.`,
    );
  }
}

export interface JournalLineCandidate {
  ledgerAccountId: string;
  debitAmount: string | number;
  creditAmount: string | number;
  studentId?: string | null;
  financialAccountId?: string | null;
  feeCategoryId?: string | null;
  expenseCategoryId?: string | null;
  memo?: string | null;
}

export interface LedgerAccountPolicy {
  id: string;
  code: string;
  isActive: boolean;
  isControlAccount: boolean;
}

export interface ValidatedJournalLine {
  lineNumber: number;
  ledgerAccountId: string;
  debitAmount: string;
  creditAmount: string;
  debitMinor: bigint;
  creditMinor: bigint;
  studentId: string | null;
  financialAccountId: string | null;
  feeCategoryId: string | null;
  expenseCategoryId: string | null;
  memo: string | null;
}

export function validateJournalLines(
  lines: ReadonlyArray<JournalLineCandidate>,
  accountMap: ReadonlyMap<string, LedgerAccountPolicy>,
  options: { allowControlAccounts?: boolean } = {},
): {
  totalDebit: string;
  totalCredit: string;
  totalDebitMinor: bigint;
  totalCreditMinor: bigint;
  normalizedLines: ValidatedJournalLine[];
} {
  if (lines.length < 2) {
    throw new AppError(400, 'JOURNAL_TOO_FEW_LINES', 'A journal entry must contain at least 2 lines.');
  }

  let totalDebitMinor = 0n;
  let totalCreditMinor = 0n;
  const normalizedLines: ValidatedJournalLine[] = [];

  for (let idx = 0; idx < lines.length; idx += 1) {
    const raw = lines[idx]!;
    const account = accountMap.get(raw.ledgerAccountId);
    if (!account) {
      throw new AppError(400, 'LEDGER_ACCOUNT_NOT_FOUND', `Referenced ledger account on line ${idx + 1} does not exist.`);
    }
    if (!account.isActive) {
      throw new AppError(409, 'LEDGER_ACCOUNT_INACTIVE', `Ledger account ${account.code} is inactive.`);
    }
    if (account.isControlAccount && !options.allowControlAccounts) {
      throw new AppError(
        403,
        'CONTROL_ACCOUNT_RESTRICTED',
        `Direct manual posting to control account ${account.code} is prohibited.`,
      );
    }

    const debitMinor = toMinorUnits(raw.debitAmount);
    const creditMinor = toMinorUnits(raw.creditAmount);

    if (debitMinor < 0n || creditMinor < 0n) {
      throw new AppError(400, 'INVALID_JOURNAL_AMOUNT', `Journal line ${idx + 1} amounts cannot be negative.`);
    }
    const isDebitOnly = debitMinor > 0n && creditMinor === 0n;
    const isCreditOnly = creditMinor > 0n && debitMinor === 0n;
    if (!isDebitOnly && !isCreditOnly) {
      throw new AppError(
        400,
        'INVALID_JOURNAL_LINE',
        `Journal line ${idx + 1} must contain exactly one positive debit or positive credit.`,
      );
    }

    totalDebitMinor += debitMinor;
    totalCreditMinor += creditMinor;

    normalizedLines.push({
      lineNumber: idx + 1,
      ledgerAccountId: raw.ledgerAccountId,
      debitAmount: fromMinorUnits(debitMinor),
      creditAmount: fromMinorUnits(creditMinor),
      debitMinor,
      creditMinor,
      studentId: raw.studentId ?? null,
      financialAccountId: raw.financialAccountId ?? null,
      feeCategoryId: raw.feeCategoryId ?? null,
      expenseCategoryId: raw.expenseCategoryId ?? null,
      memo: raw.memo ?? null,
    });
  }

  if (totalDebitMinor <= 0n || totalDebitMinor !== totalCreditMinor) {
    throw new AppError(
      400,
      'UNBALANCED_JOURNAL',
      `Journal entry is unbalanced (debit ${fromMinorUnits(totalDebitMinor)} != credit ${fromMinorUnits(totalCreditMinor)}).`,
    );
  }

  return {
    totalDebit: fromMinorUnits(totalDebitMinor),
    totalCredit: fromMinorUnits(totalCreditMinor),
    totalDebitMinor,
    totalCreditMinor,
    normalizedLines,
  };
}

export function buildReversalLines(
  originalLines: ReadonlyArray<{
    ledgerAccountId: string;
    debitAmount: string | number;
    creditAmount: string | number;
    studentId?: string | null;
    financialAccountId?: string | null;
    feeCategoryId?: string | null;
    expenseCategoryId?: string | null;
    memo?: string | null;
  }>,
  reason: string,
): JournalLineCandidate[] {
  return originalLines.map((line) => ({
    ledgerAccountId: line.ledgerAccountId,
    debitAmount: fromMinorUnits(toMinorUnits(line.creditAmount)),
    creditAmount: fromMinorUnits(toMinorUnits(line.debitAmount)),
    studentId: line.studentId ?? null,
    financialAccountId: line.financialAccountId ?? null,
    feeCategoryId: line.feeCategoryId ?? null,
    expenseCategoryId: line.expenseCategoryId ?? null,
    memo: line.memo ? `Reversal: ${line.memo}` : `Reversal: ${reason}`.slice(0, 240),
  }));
}

/**
 * Authoritative financial-account transaction sign convention:
 * inflow -> positive amount; outflow -> negative amount.
 * Account balance is always SUM(signed amounts); opening_balance metadata is never added again.
 */
export function signedAccountTransactionAmount(
  direction: 'inflow' | 'outflow',
  magnitude: string | number,
): string {
  const minor = toMinorUnits(magnitude);
  if (minor <= 0n) {
    throw new AppError(400, 'INVALID_TRANSACTION_AMOUNT', 'Transaction amount must be greater than zero.');
  }
  return fromMinorUnits(direction === 'inflow' ? minor : -minor);
}

export function computeAccountBalanceFromTransactions(
  signedAmounts: ReadonlyArray<string | number>,
): string {
  let balanceMinor = 0n;
  for (const amount of signedAmounts) {
    balanceMinor += toMinorUnits(amount);
  }
  return fromMinorUnits(balanceMinor);
}

/**
 * Masks bank/MFS account identifiers so raw full account numbers are never stored or returned.
 */
export function maskAccountNumber(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.replace(/\s+/g, '').trim();
  if (!cleaned) return null;
  if (cleaned.length <= 4) {
    return `••••${cleaned.slice(-2)}`;
  }
  return `••••${cleaned.slice(-4)}`;
}

function stableSortValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stableSortValue);
  }
  if (value !== null && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(obj).sort()) {
      sorted[key] = stableSortValue(obj[key]);
    }
    return sorted;
  }
  return value;
}

export function computeCanonicalPayloadHash(payload: unknown): string {
  const canonical = JSON.stringify(stableSortValue(payload));
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

/**
 * Enforces Stage 6A approved maker/checker rules:
 * - No self-approval or self-rejection, even for admin role.
 * - Pending requests only.
 * - Checker must hold required permission (or be a distinct admin).
 * - Rejection requires a documented reason (>= 3 chars).
 */
export function evaluateApprovalDecision(params: {
  status: string;
  requestedBy: string;
  actorUserId: string;
  actorRole: string;
  actorPermissions: ReadonlyArray<string>;
  requiredPermission: string;
  action: 'approve' | 'reject';
  reason: string | null;
}): void {
  if (params.status !== 'pending') {
    throw new AppError(
      409,
      'APPROVAL_NOT_PENDING',
      `Only pending requests can be decided (current status: ${params.status}).`,
    );
  }

  if (params.actorUserId === params.requestedBy) {
    throw new AppError(
      403,
      'SELF_APPROVAL_FORBIDDEN',
      'You cannot approve or reject a request you submitted. A second distinct authorized user must decide it.',
    );
  }

  const hasCheckerPermission =
    params.actorRole === 'admin' ||
    params.actorPermissions.includes(params.requiredPermission);

  if (!hasCheckerPermission) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'You do not have the required permission to decide this approval request.',
    );
  }

  if (params.action === 'reject') {
    const trimmed = params.reason?.trim() ?? '';
    if (trimmed.length < 3) {
      throw new AppError(
        400,
        'REJECTION_REASON_REQUIRED',
        'A rejection reason of at least 3 characters is required.',
      );
    }
  }
}

export function buildSequenceKey(
  prefix: 'JV' | 'APR' | 'TRF' | 'EXP' | 'REC',
  isoDate: string,
): { key: string; year: string } {
  const year = /^\d{4}/.test(isoDate) ? isoDate.slice(0, 4) : String(new Date().getUTCFullYear());
  return { key: `${prefix}:${year}`, year };
}
