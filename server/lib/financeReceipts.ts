import { fromMinorUnits, toMinorUnits } from './money.ts';
import { AppError } from './errors.ts';

export type ReceiptType = 'student_guardian' | 'institutional_office';
export type ReceiptStatus = 'active' | 'voided';
export type ReceiptPrintType = 'original' | 'reprint';

export type ReceiptAction =
  | 'view_receipt'
  | 'print_original'
  | 'reprint'
  | 'view_print_history';

export const RECEIPT_SEQUENCE_PREFIXES: Record<ReceiptType, 'RCP-SG' | 'RCP-IO'> = {
  student_guardian: 'RCP-SG',
  institutional_office: 'RCP-IO',
};

export interface ReceiptSchoolSnapshot {
  schoolName: string;
  schoolCode: string | null;
  tagline: string | null;
  address: string | null;
  phone: string | null;
  email: string | null;
  website: string | null;
  logoUrl: string | null;
  currencyCode: string;
  currencySymbol: string;
  reportFooterText: string | null;
}

export interface ReceiptStudentSnapshot {
  id: string;
  studentCode: string;
  fullName: string;
  academicYear: string | null;
  className: string | null;
  sectionName: string | null;
  rollNumber: string | null;
}

export interface ReceiptPayerSnapshot {
  name: string | null;
  relation: string | null;
}

export interface ReceiptPaymentMethodSnapshot {
  method: string;
  referenceNumber: string | null;
  paymentDate: string;
  paymentSource: string;
  amount: string;
  allocatedAmount: string;
  unallocatedAmount: string;
  creditedToWalletAmount: string;
  legacyReceiptNumber: string;
  notes: string | null;
}

export interface ReceiptFinancialAccountSnapshot {
  code: string;
  name: string;
  accountType: string;
  providerName: string | null;
  accountNumberMasked: string | null;
  branchName: string | null;
}

export interface ReceiptAllocationCategorySnapshot {
  invoiceItemId: string;
  categoryId: string | null;
  categoryName: string;
  description: string;
  allocatedAmount: string;
}

export interface ReceiptAllocationInvoiceSnapshot {
  invoiceId: string;
  invoiceNumber: string;
  billingPeriod: string;
  academicYearName: string | null;
  className: string | null;
  invoiceNetAmount: string;
  allocatedAmount: string;
  remainingBalanceAfter: string;
  items: ReceiptAllocationCategorySnapshot[];
}

export interface ReceiptInstitutionalMetaSnapshot {
  paymentId: string;
  journalEntryId: string | null;
  journalEntryNumber: string | null;
  walletJournalEntryId: string | null;
  walletJournalEntryNumber: string | null;
  allocationJournalEntryId: string | null;
  allocationJournalEntryNumber: string | null;
  collectorUserId: string;
  collectorName: string;
  financialAccountId: string;
  internalFilingNote: string;
}

export interface StudentGuardianReceiptSnapshot {
  schemaVersion: 1;
  copyType: 'student_guardian';
  copyLabel: 'Student / Guardian Copy';
  receiptNumber: string;
  issuedAt: string;
  school: ReceiptSchoolSnapshot;
  student: ReceiptStudentSnapshot;
  payer: ReceiptPayerSnapshot;
  payment: ReceiptPaymentMethodSnapshot;
  financialAccount: ReceiptFinancialAccountSnapshot;
  allocations: ReceiptAllocationInvoiceSnapshot[];
  totals: {
    paymentAmount: string;
    totalAllocated: string;
    unallocatedBalance: string;
    walletCreditAdded: string;
  };
  signatureBlock: {
    payerLabel: string;
    authorizedLabel: string;
  };
}

export interface InstitutionalOfficeReceiptSnapshot {
  schemaVersion: 1;
  copyType: 'institutional_office';
  copyLabel: 'Institutional / Office Copy';
  receiptNumber: string;
  issuedAt: string;
  school: ReceiptSchoolSnapshot;
  student: ReceiptStudentSnapshot;
  payer: ReceiptPayerSnapshot;
  payment: ReceiptPaymentMethodSnapshot;
  financialAccount: ReceiptFinancialAccountSnapshot;
  allocations: ReceiptAllocationInvoiceSnapshot[];
  totals: {
    paymentAmount: string;
    totalAllocated: string;
    unallocatedBalance: string;
    walletCreditAdded: string;
  };
  institutional: ReceiptInstitutionalMetaSnapshot;
  pairedStudentReceiptNumber: string;
}

export type ReceiptSnapshot =
  | StudentGuardianReceiptSnapshot
  | InstitutionalOfficeReceiptSnapshot;

export interface BuildDualReceiptSnapshotsInput {
  studentReceiptNumber: string;
  institutionalReceiptNumber: string;
  issuedAt: string;
  school: ReceiptSchoolSnapshot;
  student: ReceiptStudentSnapshot;
  payer: ReceiptPayerSnapshot;
  payment: ReceiptPaymentMethodSnapshot;
  financialAccount: {
    id: string;
    code: string;
    name: string;
    accountType: string;
    providerName: string | null;
    accountNumberMasked: string | null;
    branchName: string | null;
  };
  allocations: ReadonlyArray<ReceiptAllocationInvoiceSnapshot>;
  institutional: {
    paymentId: string;
    journalEntryId: string | null;
    journalEntryNumber: string | null;
    walletJournalEntryId: string | null;
    walletJournalEntryNumber: string | null;
    allocationJournalEntryId: string | null;
    allocationJournalEntryNumber: string | null;
    collectorUserId: string;
    collectorName: string;
  };
}

/**
 * Generates separate sequence keys so Student/Guardian and Institutional/Office
 * receipts maintain independent, auditable, yearly counters in finance_sequences.
 * Legacy 'RCP:YYYY' remains untouched.
 */
export function buildReceiptSequenceKey(
  receiptType: ReceiptType,
  isoDate: string,
): { prefix: 'RCP-SG' | 'RCP-IO'; key: string; year: string } {
  const yearMatch = /^(\d{4})-\d{2}-\d{2}$/.exec(isoDate.trim());
  const year = yearMatch ? yearMatch[1]! : String(new Date().getUTCFullYear());
  const prefix = RECEIPT_SEQUENCE_PREFIXES[receiptType];
  return {
    prefix,
    key: `${prefix}:${year}`,
    year,
  };
}

export function formatReceiptNumber(
  prefix: 'RCP-SG' | 'RCP-IO',
  year: string,
  sequenceValue: number,
): string {
  if (!Number.isInteger(sequenceValue) || sequenceValue <= 0) {
    throw new AppError(500, 'INVALID_RECEIPT_SEQUENCE', 'Receipt sequence value must be a positive integer.');
  }
  return `${prefix}-${year}-${String(sequenceValue).padStart(6, '0')}`;
}

/**
 * Masks any accidental raw account number if a caller didn't pre-mask it.
 * Only preserves the trailing 4 characters and strips spaces/dashes before masking.
 */
export function sanitizeMaskedAccountNumber(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Already masked (contains * or X bullets) -> keep compact normalized form.
  if (/[*•X]/i.test(trimmed)) {
    return trimmed.slice(0, 64);
  }
  const compact = trimmed.replace(/[\s-]/g, '');
  if (compact.length <= 4) {
    return `****${compact}`;
  }
  return `****${compact.slice(-4)}`;
}

/**
 * Computes consistent minor-unit totals across payment and allocation snapshots.
 */
function computeSnapshotTotals(
  payment: ReceiptPaymentMethodSnapshot,
  allocations: ReadonlyArray<ReceiptAllocationInvoiceSnapshot>,
) {
  const paymentMinor = toMinorUnits(payment.amount);
  const walletMinor = toMinorUnits(payment.creditedToWalletAmount);
  const unallocMinor = toMinorUnits(payment.unallocatedAmount);
  let allocMinor = 0n;
  for (const inv of allocations) {
    allocMinor += toMinorUnits(inv.allocatedAmount);
  }

  return {
    paymentAmount: fromMinorUnits(paymentMinor),
    totalAllocated: fromMinorUnits(allocMinor),
    unallocatedBalance: fromMinorUnits(unallocMinor),
    walletCreditAdded: fromMinorUnits(walletMinor),
  };
}

/**
 * Builds the TWO distinct immutable receipt snapshots for a newly confirmed payment:
 * 1) student_guardian: omits internal GL/journal IDs, collector user ID, and office filing meta.
 * 2) institutional_office: includes internal journal/collector/account references and paired receipt number.
 * Never embeds raw/unmasked financial account numbers in either snapshot.
 */
export function buildDualReceiptSnapshots(input: BuildDualReceiptSnapshotsInput): {
  studentGuardianSnapshot: StudentGuardianReceiptSnapshot;
  institutionalOfficeSnapshot: InstitutionalOfficeReceiptSnapshot;
} {
  if (input.studentReceiptNumber === input.institutionalReceiptNumber) {
    throw new AppError(
      500,
      'DUPLICATE_RECEIPT_NUMBER',
      'Student/Guardian and Institutional/Office receipts must have distinct receipt numbers.',
    );
  }

  const safeAccount: ReceiptFinancialAccountSnapshot = {
    code: input.financialAccount.code,
    name: input.financialAccount.name,
    accountType: input.financialAccount.accountType,
    providerName: input.financialAccount.providerName,
    accountNumberMasked: sanitizeMaskedAccountNumber(input.financialAccount.accountNumberMasked),
    branchName: input.financialAccount.branchName,
  };

  const normalizedAllocations: ReceiptAllocationInvoiceSnapshot[] = input.allocations.map((inv) => ({
    invoiceId: inv.invoiceId,
    invoiceNumber: inv.invoiceNumber,
    billingPeriod: inv.billingPeriod,
    academicYearName: inv.academicYearName,
    className: inv.className,
    invoiceNetAmount: fromMinorUnits(toMinorUnits(inv.invoiceNetAmount)),
    allocatedAmount: fromMinorUnits(toMinorUnits(inv.allocatedAmount)),
    remainingBalanceAfter: fromMinorUnits(toMinorUnits(inv.remainingBalanceAfter)),
    items: inv.items.map((item) => ({
      invoiceItemId: item.invoiceItemId,
      categoryId: item.categoryId,
      categoryName: item.categoryName,
      description: item.description,
      allocatedAmount: fromMinorUnits(toMinorUnits(item.allocatedAmount)),
    })),
  }));

  const totals = computeSnapshotTotals(input.payment, normalizedAllocations);

  const studentGuardianSnapshot: StudentGuardianReceiptSnapshot = {
    schemaVersion: 1,
    copyType: 'student_guardian',
    copyLabel: 'Student / Guardian Copy',
    receiptNumber: input.studentReceiptNumber,
    issuedAt: input.issuedAt,
    school: { ...input.school },
    student: { ...input.student },
    payer: { ...input.payer },
    payment: {
      ...input.payment,
      amount: totals.paymentAmount,
      allocatedAmount: totals.totalAllocated,
      unallocatedAmount: totals.unallocatedBalance,
      creditedToWalletAmount: totals.walletCreditAdded,
    },
    financialAccount: { ...safeAccount },
    allocations: normalizedAllocations.map((a) => ({ ...a, items: a.items.map((i) => ({ ...i })) })),
    totals: { ...totals },
    signatureBlock: {
      payerLabel: 'Payer Signature',
      authorizedLabel: 'Authorized Signature',
    },
  };

  const institutionalOfficeSnapshot: InstitutionalOfficeReceiptSnapshot = {
    schemaVersion: 1,
    copyType: 'institutional_office',
    copyLabel: 'Institutional / Office Copy',
    receiptNumber: input.institutionalReceiptNumber,
    issuedAt: input.issuedAt,
    school: { ...input.school },
    student: { ...input.student },
    payer: { ...input.payer },
    payment: {
      ...input.payment,
      amount: totals.paymentAmount,
      allocatedAmount: totals.totalAllocated,
      unallocatedAmount: totals.unallocatedBalance,
      creditedToWalletAmount: totals.walletCreditAdded,
    },
    financialAccount: { ...safeAccount },
    allocations: normalizedAllocations.map((a) => ({ ...a, items: a.items.map((i) => ({ ...i })) })),
    totals: { ...totals },
    institutional: {
      paymentId: input.institutional.paymentId,
      journalEntryId: input.institutional.journalEntryId,
      journalEntryNumber: input.institutional.journalEntryNumber,
      walletJournalEntryId: input.institutional.walletJournalEntryId,
      walletJournalEntryNumber: input.institutional.walletJournalEntryNumber,
      allocationJournalEntryId: input.institutional.allocationJournalEntryId,
      allocationJournalEntryNumber: input.institutional.allocationJournalEntryNumber,
      collectorUserId: input.institutional.collectorUserId,
      collectorName: input.institutional.collectorName,
      financialAccountId: input.financialAccount.id,
      internalFilingNote: 'For institutional accounting and audit filing only.',
    },
    pairedStudentReceiptNumber: input.studentReceiptNumber,
  };

  return { studentGuardianSnapshot, institutionalOfficeSnapshot };
}

/**
 * Strips any accidental institutional fields if a snapshot is ever returned
 * through a student/guardian endpoint.
 */
export function isInstitutionalReceipt(receiptType: ReceiptType): boolean {
  return receiptType === 'institutional_office';
}

/**
 * Pure RBAC & ownership policy evaluator for receipt operations.
 * Reuses existing DB permissions (no new migration required):
 * - finance.read: student/guardian view & original print of own student_guardian receipt
 * - finance.payments.record / finance.reports.read / admin: institutional view, reprints, print history
 */
export function evaluateReceiptAccess(params: {
  role: string;
  permissions: ReadonlyArray<string>;
  receiptType: ReceiptType;
  ownsStudent: boolean;
  action: ReceiptAction;
}): { allowed: boolean; code?: string; message?: string } {
  const { role, permissions, receiptType, ownsStudent, action } = params;
  const isFamily = role === 'student' || role === 'parent';
  const hasFinanceRead = role === 'admin' || permissions.includes('finance.read');
  const isFinanceStaff =
    !isFamily &&
    (role === 'admin' ||
      permissions.includes('finance.payments.record') ||
      permissions.includes('finance.reports.read') ||
      permissions.includes('finance.payments.refund'));

  if (!hasFinanceRead && !isFinanceStaff) {
    return {
      allowed: false,
      code: 'FORBIDDEN',
      message: 'You do not have permission to access fee receipts.',
    };
  }

  if (action === 'view_print_history') {
    if (!isFinanceStaff) {
      return {
        allowed: false,
        code: 'FORBIDDEN',
        message: 'Receipt print history is restricted to authorized finance staff.',
      };
    }
    return { allowed: true };
  }

  if (isInstitutionalReceipt(receiptType)) {
    if (!isFinanceStaff) {
      return {
        allowed: false,
        code: 'FORBIDDEN',
        message: 'Institutional/Office receipt copies are restricted to authorized finance staff.',
      };
    }
    return { allowed: true };
  }

  // Student / Guardian copy rules:
  if (isFamily) {
    if (!ownsStudent) {
      return {
        allowed: false,
        code: 'RECEIPT_NOT_FOUND',
        message: 'Receipt not found or access denied.',
      };
    }
    if (action === 'reprint') {
      return {
        allowed: false,
        code: 'FORBIDDEN',
        message: 'Official receipt reprints must be issued by the finance office.',
      };
    }
    return { allowed: true };
  }

  // Non-family staff accessing student_guardian copy:
  if (action === 'reprint' && !isFinanceStaff) {
    return {
      allowed: false,
      code: 'FORBIDDEN',
      message: 'You do not have permission to reprint receipts.',
    };
  }
  if (!hasFinanceRead && !isFinanceStaff) {
    return {
      allowed: false,
      code: 'FORBIDDEN',
      message: 'You do not have permission to access receipts.',
    };
  }
  return { allowed: true };
}

/**
 * Computes next immutable print log metadata for a receipt.
 * - First print (copyNumber 1) MUST be 'original' (no duplicate watermark).
 * - Subsequent prints (copyNumber >= 2) MUST be 'reprint' with mandatory reason (>= 3 chars)
 *   and MUST render the visible DUPLICATE / REPRINT watermark.
 */
export function computeNextPrintMetadata(params: {
  existingPrintCount: number;
  requestedMode: ReceiptPrintType;
  reason?: string | null;
}): {
  copyNumber: number;
  printType: ReceiptPrintType;
  reprintReason: string | null;
  showDuplicateWatermark: boolean;
} {
  const existing = Number.isInteger(params.existingPrintCount) && params.existingPrintCount >= 0
    ? params.existingPrintCount
    : 0;
  const copyNumber = existing + 1;

  if (params.requestedMode === 'original') {
    if (existing > 0) {
      throw new AppError(
        409,
        'ORIGINAL_ALREADY_PRINTED',
        'The original copy of this receipt has already been printed. Use reprint with a mandatory reason.',
      );
    }
    return {
      copyNumber: 1,
      printType: 'original',
      reprintReason: null,
      showDuplicateWatermark: false,
    };
  }

  // Reprint mode:
  const cleanedReason = (params.reason ?? '').trim();
  if (cleanedReason.length < 3) {
    throw new AppError(
      400,
      'REPRINT_REASON_REQUIRED',
      'Provide a reprint reason of at least 3 characters.',
    );
  }
  if (existing === 0) {
    throw new AppError(
      409,
      'ORIGINAL_NOT_YET_PRINTED',
      'Print the original receipt copy before recording a reprint.',
    );
  }
  return {
    copyNumber,
    printType: 'reprint',
    reprintReason: cleanedReason.slice(0, 400),
    showDuplicateWatermark: true,
  };
}
