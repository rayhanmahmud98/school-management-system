export interface FeeCategoryItem {
  id: string;
  name: string;
  code: string;
  frequency: string;
  description: string | null;
  status: string;
  ledgerAccountId: string | null;
  ledgerAccountCode: string | null;
  ledgerAccountName: string | null;
}

export interface FeeStructureItem {
  id: string;
  academicYearId: string;
  academicYearName: string;
  classId: string;
  className: string;
  categoryId: string;
  categoryName: string;
  frequency: string;
  amount: number;
  dueDay: number;
  description: string | null;
  status: string;
}

export interface LedgerAccountItem {
  id: string;
  code: string;
  name: string;
  accountType: 'asset' | 'liability' | 'equity' | 'revenue' | 'expense';
  normalBalance: 'debit' | 'credit';
  parentId: string | null;
  parentCode: string | null;
  parentName: string | null;
  isSystem: boolean;
  isControlAccount: boolean;
  isActive: boolean;
  description: string | null;
  createdAt: string;
}

export interface FiscalPeriodItem {
  id: string;
  code: string;
  name: string;
  fiscalYearLabel: string;
  fiscalYearStartYear: number;
  periodNumber: number;
  startDate: string;
  endDate: string;
  timezone: string;
  status: 'open' | 'soft_closed' | 'closed';
  closedAt: string | null;
  closedByName: string | null;
  reopenedAt: string | null;
  reopenedByName: string | null;
  reopenReason: string | null;
  notes: string | null;
}

export interface FinancialAccountItem {
  id: string;
  code: string;
  name: string;
  accountType: 'cash' | 'bank' | 'mfs';
  ledgerAccountId: string;
  ledgerAccountCode: string;
  providerName: string | null;
  accountNumberMasked: string | null;
  branchName: string | null;
  openingBalanceMetadata: string;
  openingBalanceDate: string;
  currentBalance: string;
  transactionCount: number;
  allowNegativeBalance: boolean;
  status: 'active' | 'inactive' | 'archived';
  createdAt: string;
}

export interface AccountTransactionItem {
  id: string;
  journalEntryId: string;
  journalEntryNumber: string;
  transactionDate: string;
  direction: 'inflow' | 'outflow';
  amount: string;
  runningBalance: string;
  sourceType: string;
  externalReference: string | null;
  description: string;
  recordedByName: string | null;
  createdAt: string;
}

export interface JournalSummaryItem {
  id: string;
  entryNumber: string;
  entryDate: string;
  fiscalPeriodCode: string;
  sourceType: string;
  sourceId: string;
  description: string;
  status: string;
  reversalOfEntryId: string | null;
  reversedByEntryId: string | null;
  totalDebit: string;
  totalCredit: string;
  lineCount: number;
  createdByName: string | null;
  createdAt: string;
}

export interface JournalDetailItem {
  id: string;
  entryNumber: string;
  entryDate: string;
  fiscalPeriodCode: string;
  sourceType: string;
  sourceId: string;
  description: string;
  status: string;
  reversalOfEntryId: string | null;
  reversedByEntryId: string | null;
  approvalRequestId: string | null;
  createdByName: string | null;
  approvedByName: string | null;
  createdAt: string;
  lines: Array<{
    id: string;
    lineNumber: number;
    ledgerAccountId: string;
    accountCode: string;
    accountName: string;
    debitAmount: string;
    creditAmount: string;
    memo: string | null;
  }>;
}

export interface TrialBalanceResponse {
  asOf: string | null;
  periodId: string | null;
  accounts: Array<{
    id: string;
    code: string;
    name: string;
    accountType: string;
    normalBalance: string;
    totalDebit: string;
    totalCredit: string;
    netBalance: string;
  }>;
  totalDebits: string;
  totalCredits: string;
  isBalanced: boolean;
}

export interface ApprovalRequestItem {
  id: string;
  requestNumber: string;
  requestType: string;
  targetType: string;
  targetId: string | null;
  amount: string | null;
  reason: string;
  payload: Record<string, unknown>;
  status: 'pending' | 'approved' | 'rejected' | 'cancelled' | 'executed';
  requiredPermission: string;
  requestedBy: string;
  requestedByName: string | null;
  requestedAt: string;
  decidedBy: string | null;
  decidedByName: string | null;
  decidedAt: string | null;
  decisionReason: string | null;
  executedAt: string | null;
  supersedesRequestId: string | null;
}

export interface AccountingOverviewData {
  cutoverStatus: 'foundation_only';
  fiscalCalendar: {
    rule: string;
    timezone: string;
  };
  legacySubLedger: {
    invoiceCount: number;
    netBilled: string;
    collected: string;
    outstanding: string;
    overdueCount: number;
  };
  generalLedger: {
    activeFinancialAccounts: number;
    totalLiquidBalance: string;
    journalEntryCount: number;
    totalDebits: string;
    totalCredits: string;
    isBalanced: boolean;
  };
  fiscalPeriods: {
    openCount: number;
    softClosedCount: number;
    closedCount: number;
    currentPeriodCode: string | null;
    currentPeriodStatus: string | null;
  };
  approvals: {
    pendingCount: number;
  };
}

export function labelize(v: string): string {
  return v.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Sums decimal money strings using integer minor units for safe client-side previews.
 */
export function sumDecimalStrings(values: ReadonlyArray<string>): string {
  let cents = 0;
  for (const raw of values) {
    const cleaned = raw.trim();
    const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(cleaned);
    if (!match) continue;
    const whole = Number(match[1]);
    const frac = Number((match[2] ?? '').padEnd(2, '0'));
    cents += whole * 100 + frac;
  }
  const whole = Math.floor(cents / 100);
  const frac = String(cents % 100).padStart(2, '0');
  return `${whole}.${frac}`;
}

// ---- Stage 6C Part 4 Dual Receipt DTOs ----

export interface ReceiptListItem {
  id: string;
  paymentId: string;
  receiptType: 'student_guardian' | 'institutional_office';
  receiptNumber: string;
  legacyReceiptNumber: string;
  status: 'active' | 'voided';
  studentId: string;
  studentName: string;
  studentCode: string;
  paymentDate: string;
  paymentMethod: string;
  amount: string;
  printCount: number;
  lastPrintedAt: string | null;
  createdAt: string;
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

export interface ReceiptSnapshotDto {
  schemaVersion: 1;
  copyType: 'student_guardian' | 'institutional_office';
  copyLabel: string;
  receiptNumber: string;
  issuedAt: string;
  school: {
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
  };
  student: {
    id: string;
    studentCode: string;
    fullName: string;
    academicYear: string | null;
    className: string | null;
    sectionName: string | null;
    rollNumber: string | null;
  };
  payer: {
    name: string | null;
    relation: string | null;
  };
  payment: {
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
  };
  financialAccount: {
    code: string;
    name: string;
    accountType: string;
    providerName: string | null;
    accountNumberMasked: string | null;
    branchName: string | null;
  };
  allocations: ReceiptAllocationInvoiceSnapshot[];
  totals: {
    paymentAmount: string;
    totalAllocated: string;
    unallocatedBalance: string;
    walletCreditAdded: string;
  };
  signatureBlock?: {
    payerLabel: string;
    authorizedLabel: string;
  };
  institutional?: {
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
  };
  pairedStudentReceiptNumber?: string;
}

export interface ReceiptDetailDto {
  id: string;
  paymentId: string;
  studentId?: string;
  receiptType: 'student_guardian' | 'institutional_office';
  receiptNumber: string;
  status: 'active' | 'voided';
  voidReason?: string | null;
  voidedAt?: string | null;
  printCount: number;
  lastPrintedAt: string | null;
  isReprintNext: boolean;
  createdAt: string;
  snapshot: ReceiptSnapshotDto;
}

export interface ReceiptPrintLogItem {
  id: string;
  receiptId: string;
  printedBy: string;
  printedByName?: string;
  printedAt: string;
  printType: 'original' | 'reprint';
  copyNumber: number;
  reprintReason: string | null;
}

export interface ReceiptPrintHistoryDto {
  receiptId: string;
  receiptNumber: string;
  receiptType: 'student_guardian' | 'institutional_office';
  printCount: number;
  logs: ReceiptPrintLogItem[];
}

// ---- Stage 6C Part 5 Wallet & Refund DTOs ----

export interface StudentWalletSummaryDto {
  student: { id: string; studentCode: string; fullName: string };
  wallet: {
    id: string;
    studentId: string;
    status: 'active' | 'frozen' | 'closed';
    frozenReason: string | null;
    frozenBy: string | null;
    frozenByName: string | null;
    frozenAt: string | null;
    unfrozenAt: string | null;
    createdAt: string;
  } | null;
  currentBalance: string;
  transactionCount: number;
}

export interface WalletTransactionItemDto {
  id: string;
  walletId: string;
  transactionType:
    | 'overpayment_credit'
    | 'manual_credit'
    | 'manual_debit'
    | 'invoice_application'
    | 'refund'
    | 'reversal';
  direction: 'credit' | 'debit';
  amount: string;
  relatedPaymentId: string | null;
  relatedInvoiceId: string | null;
  invoiceNumber: string | null;
  receiptNumber: string | null;
  originalTransactionId: string | null;
  journalEntryId: string | null;
  journalEntryNumber: string | null;
  approvalRequestId: string | null;
  reason: string;
  createdByName: string | null;
  createdAt: string;
  isReversed: boolean;
}

export interface RefundListItemDto {
  id: string;
  refundNumber: string;
  paymentId: string | null;
  receiptNumber: string | null;
  studentId: string;
  studentName: string;
  studentCode: string;
  refundAmount: string;
  refundReason: string;
  refundStatus: 'pending_approval' | 'approved' | 'paid' | 'rejected' | 'cancelled';
  sourceType: 'unallocated_payment' | 'payment_allocation' | 'wallet_credit';
  sourceReferenceId: string;
  approvalRequestId: string;
  requestedBy: string;
  requestedByName: string | null;
  approvedByName: string | null;
  paidByName: string | null;
  payoutAccountCode: string | null;
  payoutAccountMasked: string | null;
  requestedAt: string;
  approvedAt: string | null;
  paidAt: string | null;
}

export interface PaymentRefundDispositionDto {
  paymentId: string;
  receiptNumber: string;
  studentId: string;
  status: string;
  accountingStatus: string;
  paymentAmount: string;
  allocatedAmount: string;
  unallocatedAmount: string;
  creditedToWalletAmount: string;
  previousPaidRefunds: string;
  pendingOrApprovedRefunds: string;
  reversedAmount: string;
  remainingRefundableAmount: string;
}
