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
  cutoverStatus: 'foundation_only' | 'segregated_legacy_and_gl';
  fiscalCalendar: {
    rule: string;
    timezone: string;
  };
  legacySubLedger: {
    accountingBasis?: 'legacy_unposted';
    invoiceCount: number;
    netBilled: string;
    collected: string;
    outstanding: string;
    overdueCount: number;
  };
  glPostedInvoices?: {
    accountingBasis: 'gl_posted';
    invoiceCount: number;
    netBilled: string;
    collected: string;
    outstanding: string;
    overdueCount: number;
  };
  glControlBalances?: {
    source: 'journal_entry_lines';
    accountsReceivable1100: string;
    unallocatedReceipts2100: string;
    studentCreditWallet2200: string;
    refundsPayable2300: string;
    feeRevenue4000Total: string;
    operatingExpenses5000Total: string;
    reconciliationVariance5800: string;
  };
  generalLedger: {
    activeFinancialAccounts: number;
    totalLiquidBalance: string;
    journalEntryCount: number;
    totalDebits: string;
    totalCredits: string;
    isBalanced: boolean;
  };
  stage6c?: {
    dataSource?: 'operational_sub_ledger';
    glPaymentCount: number;
    glCollectedAmount: string;
    unallocatedReceiptsAmount: string;
    walletLiabilityBalance: string;
    walletCount: number;
    refundsPendingCount: number;
    refundsPendingAmount: string;
    refundsPendingApprovalCount?: number;
    refundsPendingApprovalAmount?: string;
    refundsApprovedPayableCount?: number;
    refundsApprovedPayableAmount?: string;
    refundsPaidCount: number;
    refundsPaidAmount: string;
    paymentReversalsCount: number;
    paymentReversalsAmount: string;
    accountTypeSummaries: Array<{
      accountType: 'cash' | 'bank' | 'mfs';
      activeCount: number;
      totalBalance: string;
    }>;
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

// ---- Stage 6C Part 6 Payment Collection, History & Allocations DTOs ----

export interface StudentPickerRecord {
  id: string;
  studentCode: string;
  fullName: string;
  className?: string | null;
  sectionName?: string | null;
  rollNumber?: string | null;
  academicYear?: string | null;
}

export interface OutstandingInvoiceItemDto {
  id: string;
  categoryId: string | null;
  categoryName: string | null;
  ledgerAccountCode: string | null;
  description: string;
  billedAmount: string;
  activeAllocatedAmount: string;
  remainingItemAmount: string;
}

export interface OutstandingInvoiceDto {
  id: string;
  invoiceNumber: string;
  billingPeriod: string;
  issueDate: string;
  dueDate: string;
  subtotalAmount: string;
  discountAmount: string;
  netAmount: string;
  paidAmount: string;
  balanceAmount: string;
  status: string;
  accountingStatus: string;
  isGlRecognized: boolean;
  items: OutstandingInvoiceItemDto[];
}

export interface PaymentListItemDto {
  id: string;
  receiptNumber: string;
  invoiceId: string | null;
  invoiceNumber: string | null;
  studentId: string;
  studentName: string;
  studentCode: string;
  amount: string;
  allocatedAmount: string;
  unallocatedAmount: string;
  creditedToWalletAmount: string;
  refundedAmount: string;
  paymentMethod: string;
  paymentSource: string;
  accountingStatus: string;
  referenceNumber: string | null;
  payerName: string | null;
  payerRelation: string | null;
  paymentDate: string;
  status: string;
  financialAccountId?: string | null;
  financialAccountCode?: string | null;
  financialAccountName: string | null;
  financialAccountMasked?: string | null;
  receivedByName: string | null;
  createdAt: string;
}

export interface AllocationLineItemDto {
  id: string;
  invoiceId: string;
  invoiceNumber: string;
  invoiceItemId: string;
  description: string;
  feeCategoryId: string | null;
  feeCategoryName: string | null;
  allocatedAmount: string;
  status: string;
}

export interface PaymentAllocationRecordDto {
  id: string;
  paymentId: string | null;
  studentId: string;
  sourceType: string;
  totalAllocatedAmount: string;
  allocationDate: string;
  status: string;
  journalEntryId: string | null;
  journalEntryNumber: string | null;
  reversalReason: string | null;
  reversedAt: string | null;
  createdAt: string;
  items: AllocationLineItemDto[];
}

export interface PaymentDetailDto {
  payment: {
    id: string;
    receiptNumber: string;
    invoiceId: string | null;
    invoiceNumber: string | null;
    studentId: string;
    studentName: string;
    studentCode: string;
    amount: string;
    paymentMethod: string;
    paymentSource: string;
    accountingStatus: string;
    financialAccountId: string | null;
    financialAccountCode: string | null;
    financialAccountName: string | null;
    journalEntryId: string | null;
    journalEntryNumber: string | null;
    referenceNumber: string | null;
    payerName: string | null;
    payerRelation: string | null;
    paymentDate: string;
    status: string;
    notes: string | null;
    reversalReason: string | null;
    reversedAt: string | null;
    receivedByName: string | null;
    createdAt: string;
  };
  balanceSummary: {
    paymentAmount: string;
    allocatedAmount: string;
    unallocatedAmount: string;
    creditedToWalletAmount: string;
    refundedAmount: string;
  };
  allocations: PaymentAllocationRecordDto[];
}

export interface CollectPaymentResultDto {
  paymentId: string;
  receiptNumber: string;
  status: string;
  accountingStatus: string;
  journalEntryId?: string | null;
  journalEntryNumber?: string | null;
  amount: string;
  unallocatedAmount: string;
  creditedToWalletAmount: string;
  alreadyExisted?: boolean;
  receipts?: Array<{
    id: string;
    receiptType: 'student_guardian' | 'institutional_office';
    receiptNumber: string;
    status: string;
  }>;
}

export interface AllocationListItemDto {
  id: string;
  paymentId: string | null;
  receiptNumber: string | null;
  studentId: string;
  studentName: string;
  studentCode: string;
  sourceType: string;
  totalAllocatedAmount: string;
  allocationDate: string;
  status: string;
  journalEntryNumber: string | null;
  itemCount: number;
  createdAt: string;
}

export interface AllocationDetailDto {
  allocation: {
    id: string;
    paymentId: string | null;
    receiptNumber: string | null;
    studentId: string;
    studentName: string;
    studentCode: string;
    sourceType: string;
    totalAllocatedAmount: string;
    allocationDate: string;
    status: string;
    journalEntryId: string | null;
    journalEntryNumber: string | null;
    reversalReason: string | null;
    reversedAt: string | null;
    createdAt: string;
    items: AllocationLineItemDto[];
  };
}

// ---- Stage 6D Account Transfers & Expense Management DTOs ----

export type AccountTransferStatusDto =
  | 'pending_approval'
  | 'executed'
  | 'rejected'
  | 'cancelled'
  | 'reversed';

export interface AccountTransferListItemDto {
  id: string;
  transferNumber: string;
  sourceAccountId: string;
  sourceAccountCode: string;
  sourceAccountName: string;
  sourceAccountType: string;
  destinationAccountId: string;
  destinationAccountCode: string;
  destinationAccountName: string;
  destinationAccountType: string;
  amount: string;
  transferDate: string;
  referenceNumber: string | null;
  reason: string;
  status: AccountTransferStatusDto;
  approvalRequestId: string;
  approvalRequestNumber: string | null;
  journalEntryId: string | null;
  journalEntryNumber: string | null;
  reversalApprovalRequestId: string | null;
  reversalJournalEntryId: string | null;
  reversalReason: string | null;
  requestedBy: string;
  requestedByName: string | null;
  approvedByName: string | null;
  executedByName: string | null;
  reversedByName: string | null;
  requestedAt: string;
  approvedAt: string | null;
  executedAt: string | null;
  reversedAt: string | null;
}

export interface AccountTransferDetailDto extends AccountTransferListItemDto {
  sourceAccountMasked: string | null;
  destinationAccountMasked: string | null;
  reversalJournalEntryNumber: string | null;
  transactions: Array<{
    id: string;
    financialAccountId: string;
    direction: 'inflow' | 'outflow';
    amount: string;
    sourceType: string;
    transactionDate: string;
    description: string;
  }>;
}

export type ExpenseCategoryStatusDto = 'active' | 'inactive';

export interface ExpenseCategoryItemDto {
  id: string;
  code: string;
  name: string;
  description: string | null;
  ledgerAccountId: string;
  ledgerAccountCode: string;
  ledgerAccountName: string;
  status: ExpenseCategoryStatusDto;
  voucherCount: number;
  createdAt: string;
  updatedAt: string;
}

export type ExpenseVoucherStatusDto =
  | 'draft'
  | 'pending_approval'
  | 'approved'
  | 'rejected'
  | 'paid'
  | 'cancelled'
  | 'reversed';

export interface ExpenseAttachmentMetaDto {
  id: string;
  originalFilename: string;
  mimeType: string;
  fileSizeBytes: number;
  checksumSha256: string;
  description: string | null;
  uploadedByName: string | null;
  createdAt: string;
}

export interface ExpenseVoucherListItemDto {
  id: string;
  voucherNumber: string;
  categoryId: string;
  categoryCode: string;
  categoryName: string;
  expenseDate: string;
  description: string;
  amount: string;
  payeeName: string;
  paymentMethod: string | null;
  financialAccountId: string | null;
  financialAccountCode: string | null;
  financialAccountName: string | null;
  paymentReference: string | null;
  status: ExpenseVoucherStatusDto;
  approvalRequestId: string | null;
  approvalRequestNumber: string | null;
  journalEntryId: string | null;
  journalEntryNumber: string | null;
  attachmentCount: number;
  createdBy: string;
  createdByName: string | null;
  requestedBy: string | null;
  approvedByName: string | null;
  paidByName: string | null;
  createdAt: string;
  paidAt: string | null;
}

export interface ExpenseVoucherDetailDto extends ExpenseVoucherListItemDto {
  ledgerAccountCode: string;
  ledgerAccountName: string;
  payeeContact: string | null;
  financialAccountMasked: string | null;
  notes: string | null;
  reversalApprovalRequestId: string | null;
  reversalJournalEntryId: string | null;
  reversalJournalEntryNumber: string | null;
  reversalReason: string | null;
  requestedByName: string | null;
  reversedByName: string | null;
  submittedAt: string | null;
  approvedAt: string | null;
  reversedAt: string | null;
  attachments: ExpenseAttachmentMetaDto[];
}

// =============================================================================
// Stage 6E: Financial Reconciliation DTOs
// =============================================================================

export type ReconSessionStatusDto =
  | 'draft'
  | 'in_review'
  | 'approved'
  | 'completed'
  | 'reopened'
  | 'cancelled';

export type ReconStatementSourceDto = 'manual' | 'csv_import' | 'mixed';

export type ReconStatementItemStatusDto =
  | 'unmatched'
  | 'matched'
  | 'adjusted'
  | 'timing_difference'
  | 'exception_accepted';

export type ReconMatchMethodDto = 'auto_exact' | 'manual';
export type ReconMatchStatusDto = 'active' | 'unmatched';

export type ReconAdjustmentTypeDto =
  | 'bank_charge'
  | 'interest_income'
  | 'cash_overage'
  | 'cash_shortage'
  | 'timing_correction'
  | 'opening_balance_correction'
  | 'other';

export type ReconAdjustmentDirectionDto = 'inflow' | 'outflow';

export type ReconAdjustmentStatusDto =
  | 'pending_approval'
  | 'posted'
  | 'rejected'
  | 'cancelled'
  | 'reversed';

export interface ReconSessionListItemDto {
  id: string;
  sessionNumber: string;
  financialAccountId: string;
  accountCode: string;
  accountName: string;
  accountType: string;
  periodStartDate: string;
  periodEndDate: string;
  currencyCode: string;
  statementOpeningBalance: string;
  statementClosingBalance: string;
  bookOpeningBalance: string;
  bookClosingBalance: string;
  adjustedStatementBalance: string | null;
  adjustedBookBalance: string | null;
  varianceAmount: string | null;
  statementSource: ReconStatementSourceDto;
  statementReference: string | null;
  statementImportSha256: string | null;
  status: ReconSessionStatusDto;
  version: number;
  notes: string | null;
  exceptionReason: string | null;
  approvalRequestId: string | null;
  reopenApprovalRequestId: string | null;
  reopenReason: string | null;
  createdBy: string;
  submittedBy: string | null;
  approvedBy: string | null;
  completedBy: string | null;
  reopenedBy: string | null;
  submittedAt: string | null;
  approvedAt: string | null;
  completedAt: string | null;
  reopenedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ReconSummaryDto {
  statementOpeningBalance: string;
  statementClosingBalance: string;
  statementMovement: string;
  bookOpeningBalance: string;
  bookClosingBalance: string;
  bookMovement: string;
  rawClosingVariance: string;
  matchedStatementCount: number;
  matchedStatementTotal: string;
  matchedBookCount: number;
  matchedBookTotal: string;
  unmatchedStatementCount: number;
  unmatchedStatementTotal: string;
  unmatchedBookCount: number;
  unmatchedBookTotal: string;
  adjustedStatementItemCount: number;
  adjustedStatementItemTotal: string;
  timingDifferenceItemCount: number;
  timingDifferenceTotal: string;
  postedAdjustmentCount: number;
  postedAdjustmentTotal: string;
  pendingAdjustmentCount: number;
  pendingAdjustmentTotal: string;
  adjustedStatementBalance: string;
  adjustedBookBalance: string;
  unexplainedDifference: string;
  isBalanced: boolean;
  canComplete: boolean;
  completionBlockers: string[];
}

export interface ReconAttachmentMetaDto {
  id: string;
  originalFilename: string;
  mimeType: string;
  fileSizeBytes: number;
  checksumSha256: string;
  description: string | null;
  uploadedBy: string;
  createdAt: string;
}

export interface ReconStatementItemDto {
  id: string;
  statementDate: string;
  description: string;
  externalReference: string | null;
  signedAmount: string;
  runningBalance: string | null;
  importRowNumber: number | null;
  entrySource: string;
  attachmentId: string | null;
  occurrenceIndex: number;
  duplicateFingerprint: string;
  matchStatus: ReconStatementItemStatusDto;
  notes: string | null;
  activeMatchId: string | null;
  matchedAccountTransactionId: string | null;
  createdAt: string;
}

export interface ReconAdjustmentDto {
  id: string;
  statementItemId: string | null;
  adjustmentType: ReconAdjustmentTypeDto;
  direction: ReconAdjustmentDirectionDto;
  amount: string;
  signedAmount: string;
  counterpartLedgerAccountId: string;
  counterpartCode: string;
  counterpartName: string;
  adjustmentDate: string;
  description: string;
  status: ReconAdjustmentStatusDto;
  approvalRequestId: string;
  journalEntryId: string | null;
  accountTransactionId: string | null;
  requestedBy: string;
  approvedBy: string | null;
  requestedAt: string;
  approvedAt: string | null;
  postedAt: string | null;
}

export interface ReconSessionDetailDto {
  session: ReconSessionListItemDto;
  summary: ReconSummaryDto;
  attachments: ReconAttachmentMetaDto[];
  statementItems: ReconStatementItemDto[];
  adjustments: ReconAdjustmentDto[];
}

export interface ReconCsvColumnMappingDto {
  date?: string;
  description?: string;
  amount?: string;
  debit?: string;
  credit?: string;
  externalReference?: string;
  runningBalance?: string;
}

export interface ReconCsvPreviewRowErrorDto {
  rowNumber: number;
  field: string;
  message: string;
}

export interface ReconCsvDuplicateRowDto {
  rowNumber: number;
  statementDate: string;
  description: string;
  signedAmount: string;
  occurrenceIndex: number;
}

export interface ReconCsvSampleRowDto {
  rowNumber: number;
  statementDate: string;
  description: string;
  externalReference: string | null;
  signedAmount: string;
  runningBalance: string | null;
  occurrenceIndex: number;
  isDuplicate: boolean;
}

export interface ReconCsvPreviewResultDto {
  sessionId: string;
  csvSha256: string;
  isSameFileAsPrevious: boolean;
  headers: string[];
  resolvedMapping: {
    dateIndex: number;
    descriptionIndex: number;
    amountIndex: number | null;
    debitIndex: number | null;
    creditIndex: number | null;
    externalReferenceIndex: number | null;
    runningBalanceIndex: number | null;
  };
  totalDataRows: number;
  validRowCount: number;
  errorCount: number;
  duplicateRowCount: number;
  canImport: boolean;
  rowErrors: ReconCsvPreviewRowErrorDto[];
  duplicateRows: ReconCsvDuplicateRowDto[];
  sampleRows: ReconCsvSampleRowDto[];
}

export interface ReconCsvImportResultDto {
  sessionId: string;
  importedCount: number;
  csvSha256: string;
  attachmentId: string | null;
  summary: ReconSummaryDto;
}

export interface ReconMatchSuggestionDto {
  exactAmount: boolean;
  exactDate: boolean;
  exactReference: boolean;
  dateDistanceDays: number;
  score: number;
  suggestedReason: string;
}

export interface ReconCandidateTxDto {
  id: string;
  transactionDate: string;
  amount: string;
  sourceType: string;
  sourceId: string;
  journalEntryId: string | null;
  externalReference: string | null;
  description: string;
  createdAt: string;
  suggestion: ReconMatchSuggestionDto | null;
}

export interface ReconMatchHistoryItemDto {
  id: string;
  statementItemId: string;
  accountTransactionId: string;
  matchMethod: ReconMatchMethodDto;
  status: ReconMatchStatusDto;
  matchReason: string | null;
  matchedBy: string;
  matchedAt: string;
  unmatchedBy: string | null;
  unmatchedAt: string | null;
  unmatchReason: string | null;
}

export interface ReconApprovalHistoryItemDto {
  id: string;
  requestNumber: string;
  requestType: string;
  amount: string | null;
  reason: string;
  status: string;
  requestedBy: string;
  requestedAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionReason: string | null;
  executedAt: string | null;
  executionResult: Record<string, unknown> | null;
}

export interface ReconTimelineEventDto {
  id: string;
  timestamp: string;
  category:
    | 'session'
    | 'attachment'
    | 'statement'
    | 'match'
    | 'adjustment'
    | 'approval';
  title: string;
  detail: string;
  actor: string | null;
  status: string | null;
}

// ---- Stage 6F Part 3 CSV Payment Import DTOs ----

export type PaymentImportBatchStatusDto =
  | 'previewed'
  | 'blocked'
  | 'executed'
  | 'failed'
  | 'cancelled';

export type PaymentImportRowValidationStatusDto = 'valid' | 'invalid' | 'duplicate';

export type PaymentImportRowProcessingStatusDto =
  | 'pending'
  | 'committed'
  | 'rolled_back'
  | 'skipped_blocked';

export interface PaymentImportPaginationDto {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface PaymentImportBatchDto {
  id: string;
  batchNumber: string;
  originalFilename: string;
  csvSha256: string;
  uploadedBy: string | null;
  uploadedByName: string | null;
  uploadedAt: string | null;
  financialAccountId: string;
  financialAccountCode: string | null;
  financialAccountName: string | null;
  importDate: string | null;
  fiscalPeriodCode: string | null;
  defaultPaymentMethod: string;
  totalRows: number;
  validRows: number;
  invalidRows: number;
  duplicateRows: number;
  totalValidAmount: string;
  status: PaymentImportBatchStatusDto;
  processingSummary: Record<string, unknown>;
  failureReason: string | null;
  executedBy: string | null;
  executedByName: string | null;
  executedAt: string | null;
  completedAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  canExecute: boolean;
  blockers: string[];
}

export interface PaymentImportRowDto {
  id: string;
  batchId: string;
  rowNumber: number;
  rawData: Record<string, string>;
  studentIdentifier: string | null;
  resolvedStudentId: string | null;
  resolvedStudentName: string | null;
  resolvedStudentCode: string | null;
  paymentAmount: string | null;
  paymentDate: string | null;
  paymentMethod: string | null;
  externalReference: string | null;
  payerName: string | null;
  payerRelation: string | null;
  notes: string | null;
  validationStatus: PaymentImportRowValidationStatusDto;
  validationErrors: string[];
  duplicateFingerprint: string | null;
  processingStatus: PaymentImportRowProcessingStatusDto;
  paymentId: string | null;
  receiptNumber: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface PaymentImportResultSummaryDto {
  committedCount: number;
  rolledBackCount: number;
  skippedBlockedCount: number;
  pendingCount: number;
  successfulPaymentReferences: Array<{
    rowNumber: number;
    paymentId: string;
    receiptNumber: string | null;
    externalReference: string | null;
    studentCode: string | null;
    amount: string | null;
    paymentDate: string | null;
  }>;
  failedRowReferences: Array<{
    rowNumber: number;
    studentIdentifier: string | null;
    externalReference: string | null;
    validationStatus: PaymentImportRowValidationStatusDto;
    processingStatus: PaymentImportRowProcessingStatusDto;
    errors: string[];
  }>;
  errorSummaries: Array<{ message: string; count: number }>;
}

export interface PaymentImportBatchListResponseDto {
  items: PaymentImportBatchDto[];
  pagination: PaymentImportPaginationDto;
}

export interface PaymentImportBatchDetailResponseDto {
  batch: PaymentImportBatchDto;
  rows: PaymentImportRowDto[];
  resultSummary: PaymentImportResultSummaryDto;
}

export interface PaymentImportRowsResponseDto {
  batchId: string;
  items: PaymentImportRowDto[];
  pagination: PaymentImportPaginationDto;
}

export interface PaymentImportRowDetailResponseDto {
  row: PaymentImportRowDto;
}

export interface PaymentImportResultsResponseDto {
  batch: PaymentImportBatchDto;
  resultSummary: PaymentImportResultSummaryDto;
}

export interface PaymentImportPreviewResponseDto {
  batch: PaymentImportBatchDto;
  rows: PaymentImportRowDto[];
  alreadyExisted: boolean;
}

export interface PaymentImportExecuteResponseDto {
  batch: PaymentImportBatchDto;
  rows: PaymentImportRowDto[];
  resultSummary: PaymentImportResultSummaryDto;
  committedCount: number;
  alreadyExecuted: boolean;
}

export interface PaymentImportCancelResponseDto {
  batch: PaymentImportBatchDto;
}

// ---- Stage 6G Legacy Financial Cutover DTOs (mirrors Part 1 & Part 2 backend responses) ----

export interface CutoverBatchDto {
  id: string;
  batchNumber: string;
  cutoverType: string;
  sourceModule: string;
  sourceTable: string;
  targetAccountingScope: 'dry_run_only' | 'gl_posted' | 'opening_balance';
  cutoverDate: string | null;
  fiscalPeriodId: string | null;
  academicYearId: string | null;
  sourcePeriodStart: string | null;
  sourcePeriodEnd: string | null;
  status:
    | 'draft'
    | 'previewed'
    | 'pending_approval'
    | 'approved'
    | 'executing'
    | 'completed'
    | 'failed'
    | 'rejected'
    | 'cancelled';
  counts: {
    totalRows: number;
    eligibleRows: number;
    openingBalanceRows: number;
    alreadyPostedRows: number;
    ineligibleRows: number;
    duplicateRows: number;
    manualReviewRows: number;
    migratedRows: number;
    skippedRows: number;
    failedRows: number;
  };
  reconciliation: {
    sourceTotalAmount: string;
    proposedDebitTotal: string;
    proposedCreditTotal: string;
    openingBalanceTotal: string;
    varianceAmount: string;
    isReconciled: boolean;
    summary: Record<string, unknown>;
  };
  approvalRequestId: string | null;
  failureReason: string | null;
  requestedBy: string;
  requestedByName: string | null;
  approvedBy: string | null;
  approvedByName: string | null;
  executedBy: string | null;
  previewedAt: string | null;
  approvedAt: string | null;
  executedAt: string | null;
  completedAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface CutoverRowDto {
  id: string;
  batchId: string;
  sourceRecordId: string;
  sourceRecordType:
    | 'student_fee_invoice'
    | 'fee_payment'
    | 'fee_waiver'
    | 'payment_allocation'
    | 'student_credit_wallet'
    | 'finance_refund'
    | 'financial_account';
  sourceReference: string | null;
  sourceDate: string | null;
  sourceAmount: string;
  studentId: string | null;
  financialAccountId: string | null;
  targetDebitAccountCode: string | null;
  targetCreditAccountCode: string | null;
  targetJournalEntryId: string | null;
  classification:
    | 'eligible_row_level_bridge'
    | 'opening_balance_required'
    | 'already_gl_posted'
    | 'ineligible_missing_source_data'
    | 'duplicate_source_record'
    | 'requires_manual_review';
  eligibilityStatus: 'eligible' | 'opening_balance' | 'excluded' | 'manual_review';
  exclusionReason: string | null;
  sourceFingerprint: string;
  sourceSnapshot: Record<string, unknown>;
  processingStatus: 'pending' | 'migrated' | 'skipped' | 'rolled_back' | 'failed';
  errorDetails: string | null;
  processedAt: string | null;
  createdAt: string | null;
}

export interface CutoverOpeningBalanceDto {
  id: string;
  referenceNumber: string;
  batchId: string;
  ledgerAccountId: string;
  ledgerAccountCode: string | null;
  ledgerAccountName: string | null;
  financialAccountId: string | null;
  financialAccountCode: string | null;
  financialAccountName: string | null;
  balanceCategory: string;
  openingAmount: string;
  direction: 'debit' | 'credit';
  cutoverDate: string | null;
  fiscalPeriodId: string;
  sourceEvidence: string;
  reconciliationReference: string;
  status: string;
  approvalRequestId: string | null;
  journalEntryId: string | null;
  requestedBy: string;
  approvedBy: string | null;
  approvedAt: string | null;
  postedAt: string | null;
  createdAt: string | null;
}

export interface CutoverBackupAttestationDto {
  id: string;
  batchId: string;
  backupReference: string;
  backupVerifiedConfirmed: boolean;
  attestationNote: string | null;
  declarationText: string;
  attestedBy: string;
  attestedByName: string | null;
  attestedAt: string | null;
  isOperatorDeclarationOnly: true;
}

export interface CutoverExecutionAvailabilityDto {
  executionEnabled: boolean;
  hasExecutePermission: boolean;
  infrastructureAvailable: boolean;
  canAttemptExecution: boolean;
  blockingConditions: Array<{ code: string; message: string }>;
}

export interface CutoverExecutionDto {
  id: string;
  batchId: string;
  approvalRequestId: string;
  backupAttestationId: string;
  approvedPreviewFingerprint: string;
  executionFingerprint: string;
  status: 'running' | 'completed' | 'failed';
  currencyCode: string;
  executedSourceCount: number;
  openingBalanceCount: number;
  skippedCount: number;
  blockedCount: number;
  journalEntriesCreated: number;
  accountTransactionsCreated: number;
  totalDebitPosted: string;
  totalCreditPosted: string;
  requestedBy: string;
  approvedBy: string;
  executedBy: string;
  executedByName: string | null;
  startedAt: string | null;
  completedAt: string | null;
  failureCode: string | null;
  failureSummary: string | null;
  executionSummary: Record<string, unknown>;
}

export interface CutoverExecutionEntryDto {
  id: string;
  executionId: string;
  batchId: string;
  cutoverRowId: string | null;
  openingBalanceId: string | null;
  sourceTable: string;
  sourceRecordId: string;
  sourceRecordType: string;
  classification: string;
  sourceAmount: string;
  currencyCode: string;
  sourceFingerprint: string;
  journalEntryId: string | null;
  journalEntryNumber: string | null;
  financialAccountTransactionId: string | null;
  approvalRequestId: string;
  executedBy: string;
  executedAt: string | null;
  entryStatus:
    | 'posted'
    | 'opening_balance_posted'
    | 'skipped_already_posted'
    | 'skipped_duplicate'
    | 'blocked';
  statusReason: string | null;
}

export interface CutoverPaginationDto {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}


