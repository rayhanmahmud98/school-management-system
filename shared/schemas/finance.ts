import { z } from 'zod';

export const FEE_FREQUENCIES = ['monthly', 'term', 'annual', 'one_time'] as const;
export const INVOICE_STATUSES = ['unpaid', 'partial', 'paid', 'overdue', 'cancelled'] as const;
export const PAYMENT_METHODS = ['cash', 'bank_transfer', 'cheque', 'card', 'mobile_money', 'other'] as const;
export const WAIVER_TYPES = ['scholarship', 'discount', 'sibling', 'hardship', 'other'] as const;

const isoDateSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD date format.');

const optionalTrimmed = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .nullable()
    .transform((v) => (v && v.length > 0 ? v : null));

export const createFeeCategorySchema = z.object({
  name: z.string().trim().min(2).max(80),
  code: z.string().trim().min(2).max(30),
  frequency: z.enum(FEE_FREQUENCIES).default('monthly'),
  description: optionalTrimmed(300),
  ledgerAccountId: z.string().uuid('Invalid ledger account ID.').optional().nullable(),
});

export const RECORD_STATUSES = ['active', 'archived'] as const;

export const updateFeeCategorySchema = z
  .object({
    name: z.string().trim().min(2).max(80).optional(),
    frequency: z.enum(FEE_FREQUENCIES).optional(),
    description: optionalTrimmed(300),
    ledgerAccountId: z.string().uuid('Invalid ledger account ID.').optional().nullable(),
    status: z.enum(RECORD_STATUSES).optional(),
  })
  .refine((d) => Object.keys(d).length > 0, {
    message: 'Provide at least one field to update.',
  });

export const createFeeStructureSchema = z.object({
  academicYearId: z.string().uuid(),
  classId: z.string().uuid(),
  categoryId: z.string().uuid(),
  amount: z.coerce.number().positive('Amount must be greater than zero.').max(10000000),
  dueDay: z.coerce.number().int().min(1).max(28).default(10),
  description: optionalTrimmed(300),
});

export const updateFeeStructureSchema = z
  .object({
    amount: z.coerce.number().positive('Amount must be greater than zero.').max(10000000).optional(),
    dueDay: z.coerce.number().int().min(1).max(28).optional(),
    description: optionalTrimmed(300),
    status: z.enum(RECORD_STATUSES).optional(),
  })
  .refine((d) => Object.keys(d).length > 0, {
    message: 'Provide at least one field to update.',
  });

export const createSingleInvoiceSchema = z
  .object({
    studentId: z.string().uuid(),
    academicYearId: z.string().uuid(),
    billingPeriod: z.string().trim().min(2).max(60),
    issueDate: isoDateSchema,
    dueDate: isoDateSchema,
    notes: optionalTrimmed(400),
    items: z
      .array(
        z.object({
          categoryId: z.string().uuid().optional().nullable(),
          description: z.string().trim().min(2).max(160),
          amount: z.coerce.number().positive().max(10000000),
        }),
      )
      .min(1, 'Add at least one fee line item.'),
  })
  .refine((d) => d.dueDate >= d.issueDate, {
    path: ['dueDate'],
    message: 'Due date must be on or after issue date.',
  });

export const generateBulkInvoicesSchema = z
  .object({
    academicYearId: z.string().uuid(),
    classId: z.string().uuid(),
    billingPeriod: z.string().trim().min(2).max(60),
    issueDate: isoDateSchema,
    dueDate: isoDateSchema,
    notes: optionalTrimmed(400),
  })
  .refine((d) => d.dueDate >= d.issueDate, {
    path: ['dueDate'],
    message: 'Due date must be on or after issue date.',
  });

export const applyWaiverSchema = z.object({
  waiverType: z.enum(WAIVER_TYPES),
  amount: z.coerce.number().positive('Waiver amount must be greater than zero.').max(10000000),
  reason: z.string().trim().min(3, 'Provide a reason for this waiver.').max(400),
});

export const recordPaymentSchema = z.object({
  invoiceId: z.string().uuid(),
  amount: z.coerce.number().positive('Payment amount must be greater than zero.').max(10000000),
  paymentMethod: z.enum(PAYMENT_METHODS),
  referenceNumber: optionalTrimmed(80),
  paymentDate: isoDateSchema,
  notes: optionalTrimmed(400),
  financialAccountId: z.string().uuid('Invalid financial account ID.').optional().nullable(),
  payerName: optionalTrimmed(120),
  payerRelation: optionalTrimmed(60),
  idempotencyKey: optionalTrimmed(120),
});

export const reversePaymentSchema = z.object({
  reason: z.string().trim().min(3, 'Provide a mandatory reason for payment reversal.').max(400),
});

export const cancelInvoiceSchema = z.object({
  reason: z.string().trim().min(3, 'Provide a reason for cancelling this invoice.').max(400),
});

export const listInvoicesQuerySchema = z.object({
  status: z.enum(INVOICE_STATUSES).optional(),
  search: z.string().trim().max(120).optional(),
  academicYearId: z.string().uuid().optional(),
  studentId: z.string().uuid().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

// ---- Stage 6B Accounting Foundation Schemas ----

export const ACCOUNT_TYPES = ['asset', 'liability', 'equity', 'revenue', 'expense'] as const;
export const NORMAL_BALANCES = ['debit', 'credit'] as const;
export const FISCAL_PERIOD_STATUSES = ['open', 'soft_closed', 'closed'] as const;
export const FINANCIAL_ACCOUNT_TYPES = ['cash', 'bank', 'mfs'] as const;
export const FINANCIAL_ACCOUNT_STATUSES = ['active', 'inactive', 'archived'] as const;
export const JOURNAL_SOURCE_TYPES = [
  'opening_balance',
  'manual_adjustment',
  'manual_reversal',
  'invoice',
  'waiver',
  'invoice_cancel',
  'payment',
  'allocation',
  'wallet_credit',
  'wallet_apply',
  'wallet_adjust',
  'refund',
  'transfer',
  'expense',
  'reconciliation_adj',
  'legacy_bridge',
] as const;

export const APPROVAL_REQUEST_TYPES = [
  'refund',
  'payment_reversal',
  'allocation_reversal',
  'wallet_adjustment',
  'account_transfer',
  'expense_payment',
  'transfer_reversal',
  'expense_reversal',
  'reconciliation_adjustment',
  'reconciliation_completion',
  'reconciliation_reopen',
  'waiver',
  'journal_reversal',
  'fiscal_period_reopen',
  'legacy_cutover',
  'cutover_opening_balance',
] as const;

export const APPROVAL_STATUSES = ['pending', 'approved', 'rejected', 'cancelled', 'executed'] as const;

const moneyStringOrNumberSchema = z
  .union([z.string(), z.number()])
  .transform((val) => (typeof val === 'number' ? val.toFixed(2) : val.trim()))
  .refine((val) => /^\d+(?:\.\d{1,2})?$/.test(val), 'Use a valid non-negative monetary amount (up to 2 decimal places).');

export const createLedgerAccountSchema = z.object({
  code: z
    .string()
    .trim()
    .min(2)
    .max(20)
    .regex(/^[A-Za-z0-9._-]+$/, 'Account code may only contain letters, digits, dots, underscores, or hyphens.'),
  name: z.string().trim().min(2).max(120),
  accountType: z.enum(ACCOUNT_TYPES),
  parentId: z.string().uuid('Invalid parent account ID.').optional().nullable(),
  description: optionalTrimmed(300),
});

export const updateLedgerAccountSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    description: optionalTrimmed(300),
    isActive: z.boolean().optional(),
  })
  .refine((d) => Object.keys(d).length > 0, {
    message: 'Provide at least one field to update.',
  });

export const listLedgerAccountsQuerySchema = z.object({
  type: z.enum(ACCOUNT_TYPES).optional(),
  active: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
});

export const generateFiscalYearSchema = z.object({
  startYear: z.coerce.number().int().min(2000).max(2100),
  timezone: z.string().trim().min(2).max(60).default('Asia/Dhaka'),
});

export const createFiscalPeriodSchema = z
  .object({
    code: z
      .string()
      .trim()
      .regex(/^\d{4}-\d{2}$/, 'Use YYYY-MM period code format.'),
    name: z.string().trim().min(3).max(80),
    fiscalYearLabel: z.string().trim().min(4).max(30),
    fiscalYearStartYear: z.coerce.number().int().min(2000).max(2100),
    periodNumber: z.coerce.number().int().min(1).max(12),
    startDate: isoDateSchema,
    endDate: isoDateSchema,
    timezone: z.string().trim().min(2).max(60).default('Asia/Dhaka'),
    notes: optionalTrimmed(300),
  })
  .refine((d) => d.endDate >= d.startDate, {
    path: ['endDate'],
    message: 'End date must be on or after start date.',
  });

export const updateFiscalPeriodStatusSchema = z.object({
  status: z.enum(FISCAL_PERIOD_STATUSES),
  reason: optionalTrimmed(400),
});

export const journalLineInputSchema = z
  .object({
    ledgerAccountId: z.string().uuid('Invalid ledger account ID.'),
    debitAmount: moneyStringOrNumberSchema.default('0.00'),
    creditAmount: moneyStringOrNumberSchema.default('0.00'),
    studentId: z.string().uuid().optional().nullable(),
    feeCategoryId: z.string().uuid().optional().nullable(),
    memo: optionalTrimmed(240),
  })
  .refine(
    (line) => {
      const d = Number(line.debitAmount);
      const c = Number(line.creditAmount);
      return (d > 0 && c === 0) || (c > 0 && d === 0);
    },
    { message: 'Each journal line must have either a positive debit or a positive credit, never both or zero.' },
  );

export const createJournalEntrySchema = z.object({
  entryDate: isoDateSchema,
  description: z.string().trim().min(3).max(400),
  idempotencyKey: optionalTrimmed(120),
  lines: z.array(journalLineInputSchema).min(2, 'Journal entry requires at least 2 lines.').max(100),
});

export const requestJournalReversalSchema = z.object({
  reason: z.string().trim().min(3, 'Provide a reason for reversing this journal entry.').max(400),
  reversalDate: isoDateSchema.optional(),
});

export const listJournalsQuerySchema = z.object({
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  sourceType: z.enum(JOURNAL_SOURCE_TYPES).optional(),
  accountId: z.string().uuid().optional(),
  periodId: z.string().uuid().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export const trialBalanceQuerySchema = z.object({
  from: isoDateSchema.optional(),
  asOf: isoDateSchema.optional(),
  periodId: z.string().uuid().optional(),
});

export const generalLedgerQuerySchema = z.object({
  ledgerAccountId: z.string().uuid('Select a valid ledger account.'),
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  periodId: z.string().uuid().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

export const incomeExpenditureQuerySchema = z.object({
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  periodId: z.string().uuid().optional(),
});

export const balanceSheetQuerySchema = z.object({
  asOf: isoDateSchema.optional(),
  periodId: z.string().uuid().optional(),
});

export const feeRevenueReportQuerySchema = z.object({
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  periodId: z.string().uuid().optional(),
});

export const expenseReportQuerySchema = z.object({
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  periodId: z.string().uuid().optional(),
  financialAccountId: z.string().uuid().optional(),
  categoryId: z.string().uuid().optional(),
});

export const receivablesLiabilitiesQuerySchema = z.object({
  asOf: isoDateSchema.optional(),
});

export const FINANCE_REPORT_EXPORT_KEYS = [
  'trial-balance',
  'general-ledger',
  'journal-register',
  'income-expenditure',
  'balance-sheet',
  'account-statement',
  'fee-revenue',
  'expense-report',
  'receivables-liabilities',
  'integrity-diagnostics',
] as const;

export type FinanceReportExportKey = (typeof FINANCE_REPORT_EXPORT_KEYS)[number];

export const financeReportExportParamsSchema = z.object({
  report: z.enum(FINANCE_REPORT_EXPORT_KEYS),
});

export const createFinancialAccountSchema = z.object({
  code: z
    .string()
    .trim()
    .min(2)
    .max(30)
    .regex(/^[A-Za-z0-9._-]+$/, 'Account code may only contain letters, digits, dots, underscores, or hyphens.'),
  name: z.string().trim().min(2).max(120),
  accountType: z.enum(FINANCIAL_ACCOUNT_TYPES),
  providerName: optionalTrimmed(100),
  accountNumber: optionalTrimmed(64),
  branchName: optionalTrimmed(100),
  openingBalance: moneyStringOrNumberSchema.default('0.00'),
  openingBalanceDate: isoDateSchema,
  allowNegativeBalance: z.boolean().default(false),
});

export const updateFinancialAccountSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    providerName: optionalTrimmed(100),
    accountNumber: optionalTrimmed(64),
    branchName: optionalTrimmed(100),
    allowNegativeBalance: z.boolean().optional(),
    status: z.enum(FINANCIAL_ACCOUNT_STATUSES).optional(),
  })
  .refine((d) => Object.keys(d).length > 0, {
    message: 'Provide at least one field to update.',
  });

export const listAccountTransactionsQuerySchema = z.object({
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});

export const createApprovalRequestSchema = z.object({
  requestType: z.enum(APPROVAL_REQUEST_TYPES),
  targetType: z.string().trim().min(2).max(60),
  targetId: z.string().uuid().optional().nullable(),
  amount: moneyStringOrNumberSchema.optional().nullable(),
  reason: z.string().trim().min(3, 'Provide a reason for this request.').max(500),
  payload: z.record(z.string(), z.unknown()).default({}),
  supersedesRequestId: z.string().uuid().optional().nullable(),
});

export const decideApprovalRequestSchema = z
  .object({
    action: z.enum(['approve', 'reject']),
    reason: optionalTrimmed(500),
  })
  .refine((d) => d.action !== 'reject' || (d.reason !== null && d.reason.length >= 3), {
    path: ['reason'],
    message: 'A reason of at least 3 characters is required to reject a request.',
  });

export const cancelApprovalRequestSchema = z.object({
  reason: optionalTrimmed(400),
});

export const listApprovalsQuerySchema = z.object({
  status: z.enum(APPROVAL_STATUSES).optional(),
  requestType: z.enum(APPROVAL_REQUEST_TYPES).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

// ---- Stage 6C Part 3 Payment Collection & Allocation Schemas ----

export const PAYMENT_STATUSES = ['completed', 'partially_refunded', 'refunded', 'reversed'] as const;
export const PAYMENT_SOURCES = ['legacy_single', 'direct_multi', 'wallet_topup', 'batch_import'] as const;
export const ACCOUNTING_STATUSES = ['legacy_unposted', 'gl_posted', 'verified_legacy'] as const;

const positiveMoneySchema = moneyStringOrNumberSchema.refine(
  (val) => {
    const parts = val.split('.');
    const whole = BigInt(parts[0] ?? '0');
    const frac = BigInt((parts[1] ?? '').padEnd(2, '0'));
    return whole * 100n + frac > 0n;
  },
  'Amount must be greater than zero.',
);

export const allocationItemInputSchema = z.object({
  invoiceItemId: z.string().uuid('Invalid invoice item ID.'),
  amount: positiveMoneySchema,
});

export const invoiceAllocationInputSchema = z.object({
  invoiceId: z.string().uuid('Invalid invoice ID.'),
  amount: positiveMoneySchema,
  items: z.array(allocationItemInputSchema).max(100).optional(),
});

export const collectPaymentSchema = z.object({
  studentId: z.string().uuid('Invalid student ID.'),
  financialAccountId: z.string().uuid('Select an active cash, bank, or MFS financial account.'),
  amount: positiveMoneySchema,
  paymentMethod: z.enum(PAYMENT_METHODS),
  referenceNumber: optionalTrimmed(80),
  paymentDate: isoDateSchema,
  payerName: optionalTrimmed(120),
  payerRelation: optionalTrimmed(60),
  notes: optionalTrimmed(400),
  idempotencyKey: z
    .string()
    .trim()
    .min(8, 'Idempotency key must be at least 8 characters.')
    .max(120, 'Idempotency key must be at most 120 characters.')
    .optional()
    .nullable()
    .transform((v) => (v && v.length > 0 ? v : null)),
  allocations: z.array(invoiceAllocationInputSchema).max(50).default([]),
  creditExcessToWallet: z.boolean().default(false),
});

export const confirmPaymentSchema = z.object({
  idempotencyKey: optionalTrimmed(120),
});

export const createPaymentAllocationSchema = z.object({
  allocationDate: isoDateSchema,
  idempotencyKey: z
    .string()
    .trim()
    .min(8, 'Idempotency key must be at least 8 characters.')
    .max(120, 'Idempotency key must be at most 120 characters.')
    .optional()
    .nullable()
    .transform((v) => (v && v.length > 0 ? v : null)),
  allocations: z
    .array(invoiceAllocationInputSchema)
    .min(1, 'Provide at least one invoice allocation.')
    .max(50),
});

export const listPaymentsQuerySchema = z.object({
  studentId: z.string().uuid().optional(),
  status: z.enum(PAYMENT_STATUSES).optional(),
  accountingStatus: z.enum(ACCOUNTING_STATUSES).optional(),
  paymentSource: z.enum(PAYMENT_SOURCES).optional(),
  paymentMethod: z.enum(PAYMENT_METHODS).optional(),
  financialAccountId: z.string().uuid().optional(),
  minAmount: moneyStringOrNumberSchema.optional(),
  maxAmount: moneyStringOrNumberSchema.optional(),
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  search: z.string().trim().max(120).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export const listAllocationsQuerySchema = z.object({
  studentId: z.string().uuid().optional(),
  paymentId: z.string().uuid().optional(),
  invoiceId: z.string().uuid().optional(),
  status: z.enum(['active', 'reversed']).optional(),
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

// ---- Stage 6C Part 4 Dual Receipts & Print Management Schemas ----

export const RECEIPT_TYPES = ['student_guardian', 'institutional_office'] as const;
export const RECEIPT_STATUSES = ['active', 'voided'] as const;
export const RECEIPT_PRINT_TYPES = ['original', 'reprint'] as const;

export const listReceiptsQuerySchema = z.object({
  studentId: z.string().uuid().optional(),
  paymentId: z.string().uuid().optional(),
  receiptType: z.enum(RECEIPT_TYPES).optional(),
  status: z.enum(RECEIPT_STATUSES).optional(),
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  search: z.string().trim().max(120).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export const printReceiptSchema = z.object({}).strict().default({});

export const reprintReceiptSchema = z.object({
  reason: z.string().trim().min(3, 'Provide a reprint reason of at least 3 characters.').max(400),
});

// ---- Stage 6C Part 5 Wallet, Refunds & Maker/Checker Reversal Schemas ----

export const WALLET_STATUSES = ['active', 'frozen', 'closed'] as const;
export const WALLET_TX_TYPES = [
  'overpayment_credit',
  'manual_credit',
  'manual_debit',
  'invoice_application',
  'refund',
  'reversal',
] as const;
export const REFUND_SOURCE_TYPES = [
  'unallocated_payment',
  'payment_allocation',
  'wallet_credit',
] as const;
export const REFUND_STATUSES = [
  'pending_approval',
  'approved',
  'paid',
  'rejected',
  'cancelled',
] as const;

export const freezeWalletSchema = z.object({
  reason: z.string().trim().min(3, 'Provide a reason for freezing this wallet.').max(400),
});

export const unfreezeWalletSchema = z.object({
  reason: z.string().trim().min(3, 'Provide a reason for unfreezing this wallet.').max(400),
});

export const applyWalletToInvoiceSchema = z.object({
  invoiceId: z.string().uuid('Invalid invoice ID.'),
  amount: positiveMoneySchema,
  allocationDate: isoDateSchema,
  reason: z.string().trim().min(3).max(300).default('Applied student wallet credit to invoice'),
  idempotencyKey: z
    .string()
    .trim()
    .min(8, 'Idempotency key must be at least 8 characters.')
    .max(120, 'Idempotency key must be at most 120 characters.')
    .optional()
    .nullable()
    .transform((v) => (v && v.length > 0 ? v : null)),
  items: z.array(allocationItemInputSchema).max(100).optional(),
});

export const requestWalletAdjustmentSchema = z.object({
  direction: z.enum(['credit', 'debit']),
  amount: positiveMoneySchema,
  counterpartLedgerAccountId: z
    .string()
    .uuid('Select a valid active non-control counterpart ledger account.'),
  adjustmentDate: isoDateSchema,
  reason: z.string().trim().min(3, 'Provide a mandatory reason for this wallet adjustment.').max(400),
});

export const requestWalletTxReversalSchema = z.object({
  reason: z.string().trim().min(3, 'Provide a mandatory reason for reversing this wallet transaction.').max(400),
  reversalDate: isoDateSchema.optional(),
});

export const createRefundRequestSchema = z
  .object({
    studentId: z.string().uuid('Invalid student ID.'),
    paymentId: z.string().uuid('Invalid payment ID.').optional().nullable(),
    sourceType: z.enum(REFUND_SOURCE_TYPES),
    sourceReferenceId: z.string().uuid('Invalid refund source reference ID.'),
    amount: positiveMoneySchema,
    reason: z.string().trim().min(3, 'Provide a mandatory reason for this refund request.').max(400),
    idempotencyKey: z
      .string()
      .trim()
      .min(8, 'Idempotency key must be at least 8 characters.')
      .max(120, 'Idempotency key must be at most 120 characters.')
      .optional()
      .nullable()
      .transform((v) => (v && v.length > 0 ? v : null)),
  })
  .refine(
    (d) => d.sourceType === 'wallet_credit' || Boolean(d.paymentId),
    { path: ['paymentId'], message: 'paymentId is required for payment-backed refunds.' },
  );

export const listRefundsQuerySchema = z.object({
  studentId: z.string().uuid().optional(),
  paymentId: z.string().uuid().optional(),
  status: z.enum(REFUND_STATUSES).optional(),
  sourceType: z.enum(REFUND_SOURCE_TYPES).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export const decideRefundSchema = z.object({
  reason: optionalTrimmed(400),
});

export const rejectRefundSchema = z.object({
  reason: z.string().trim().min(3, 'Provide a mandatory rejection reason of at least 3 characters.').max(400),
});

export const executeRefundSchema = z.object({
  payoutFinancialAccountId: z.string().uuid('Select an active cash, bank, or MFS payout account.'),
  payoutDate: isoDateSchema,
  externalReference: optionalTrimmed(100),
});

export type FeeFrequency = (typeof FEE_FREQUENCIES)[number];
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];
export type PaymentSource = (typeof PAYMENT_SOURCES)[number];
export type AccountingStatus = (typeof ACCOUNTING_STATUSES)[number];
export type ReceiptType = (typeof RECEIPT_TYPES)[number];
export type ReceiptStatus = (typeof RECEIPT_STATUSES)[number];
export type ReceiptPrintType = (typeof RECEIPT_PRINT_TYPES)[number];
export type WaiverType = (typeof WAIVER_TYPES)[number];
export type AccountType = (typeof ACCOUNT_TYPES)[number];
export type NormalBalance = (typeof NORMAL_BALANCES)[number];
export type FiscalPeriodStatus = (typeof FISCAL_PERIOD_STATUSES)[number];
export type FinancialAccountType = (typeof FINANCIAL_ACCOUNT_TYPES)[number];
export type FinancialAccountStatus = (typeof FINANCIAL_ACCOUNT_STATUSES)[number];
export type JournalSourceType = (typeof JOURNAL_SOURCE_TYPES)[number];
export type ApprovalRequestType = (typeof APPROVAL_REQUEST_TYPES)[number];
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

// =============================================================================
// Stage 6D: Account Transfers, Expense Categories, Vouchers & Attachments
// =============================================================================

export const ACCOUNT_TRANSFER_STATUSES = [
  'pending_approval',
  'executed',
  'rejected',
  'cancelled',
  'reversed',
] as const;

export const EXPENSE_CATEGORY_STATUSES = ['active', 'inactive'] as const;

export const EXPENSE_VOUCHER_STATUSES = [
  'draft',
  'pending_approval',
  'approved',
  'rejected',
  'paid',
  'cancelled',
  'reversed',
] as const;

export const EXPENSE_ATTACHMENT_MIMES = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;

export const createAccountTransferSchema = z
  .object({
    sourceAccountId: z.string().uuid('Select a valid source financial account.'),
    destinationAccountId: z.string().uuid('Select a valid destination financial account.'),
    amount: positiveMoneySchema,
    transferDate: isoDateSchema,
    referenceNumber: optionalTrimmed(100),
    reason: z.string().trim().min(3, 'Provide a clear transfer reason (minimum 3 characters).').max(400),
    idempotencyKey: optionalTrimmed(120),
  })
  .refine((data) => data.sourceAccountId !== data.destinationAccountId, {
    message: 'Source and destination financial accounts must be different.',
    path: ['destinationAccountId'],
  });

export const listAccountTransfersQuerySchema = z.object({
  status: z.enum(ACCOUNT_TRANSFER_STATUSES).optional(),
  accountId: z.string().uuid().optional(),
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  search: z.string().trim().max(120).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export const requestTransferReversalSchema = z.object({
  reason: z.string().trim().min(3, 'Provide a mandatory reversal reason (minimum 3 characters).').max(400),
  reversalDate: isoDateSchema.optional(),
});

export const cancelTransferSchema = z.object({
  reason: optionalTrimmed(400),
});

export const createExpenseCategorySchema = z.object({
  code: z
    .string()
    .trim()
    .min(2)
    .max(30)
    .regex(/^[A-Za-z0-9._-]+$/, 'Category code may only contain letters, digits, dots, underscores, or hyphens.'),
  name: z.string().trim().min(2).max(120),
  ledgerAccountId: z.string().uuid('Select an active expense ledger account.'),
  description: optionalTrimmed(300),
});

export const updateExpenseCategorySchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    ledgerAccountId: z.string().uuid('Select an active expense ledger account.').optional(),
    description: optionalTrimmed(300),
    status: z.enum(EXPENSE_CATEGORY_STATUSES).optional(),
  })
  .refine((data) => Object.values(data).some((v) => v !== undefined), {
    message: 'Provide at least one field to update.',
  });

export const listExpenseCategoriesQuerySchema = z.object({
  status: z.enum(EXPENSE_CATEGORY_STATUSES).optional(),
  search: z.string().trim().max(120).optional(),
});

export const createExpenseVoucherSchema = z.object({
  categoryId: z.string().uuid('Select an active expense category.'),
  expenseDate: isoDateSchema,
  description: z.string().trim().min(3, 'Provide a mandatory description (minimum 3 characters).').max(500),
  amount: positiveMoneySchema,
  payeeName: z.string().trim().min(2, 'Provide a mandatory payee/vendor name.').max(160),
  payeeContact: optionalTrimmed(120),
  paymentMethod: z.enum(PAYMENT_METHODS).optional().nullable(),
  financialAccountId: z.string().uuid('Invalid financial account ID.').optional().nullable(),
  paymentReference: optionalTrimmed(100),
  notes: optionalTrimmed(500),
  idempotencyKey: optionalTrimmed(120),
});

export const updateExpenseVoucherSchema = z
  .object({
    categoryId: z.string().uuid('Select an active expense category.').optional(),
    expenseDate: isoDateSchema.optional(),
    description: z.string().trim().min(3).max(500).optional(),
    amount: positiveMoneySchema.optional(),
    payeeName: z.string().trim().min(2).max(160).optional(),
    payeeContact: optionalTrimmed(120),
    paymentMethod: z.enum(PAYMENT_METHODS).optional().nullable(),
    financialAccountId: z.string().uuid().optional().nullable(),
    paymentReference: optionalTrimmed(100),
    notes: optionalTrimmed(500),
  })
  .refine((data) => Object.values(data).some((v) => v !== undefined), {
    message: 'Provide at least one field to update.',
  });

export const listExpenseVouchersQuerySchema = z.object({
  status: z.enum(EXPENSE_VOUCHER_STATUSES).optional(),
  categoryId: z.string().uuid().optional(),
  financialAccountId: z.string().uuid().optional(),
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  search: z.string().trim().max(120).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export const submitExpenseVoucherSchema = z.object({
  reason: optionalTrimmed(400),
});

export const payExpenseVoucherSchema = z.object({
  financialAccountId: z.string().uuid('Select an active cash, bank, or MFS financial account.'),
  paymentMethod: z.enum(PAYMENT_METHODS),
  paymentDate: isoDateSchema,
  paymentReference: optionalTrimmed(100),
});

export const cancelExpenseVoucherSchema = z.object({
  reason: optionalTrimmed(400),
});

export const requestExpenseReversalSchema = z.object({
  reason: z.string().trim().min(3, 'Provide a mandatory reversal reason (minimum 3 characters).').max(400),
  reversalDate: isoDateSchema.optional(),
});

export const uploadExpenseAttachmentSchema = z.object({
  originalFilename: z.string().trim().min(1).max(200),
  mimeType: z.enum(EXPENSE_ATTACHMENT_MIMES),
  contentBase64: z.string().min(1, 'Attachment file content is required.'),
  description: optionalTrimmed(300),
});

export type AccountTransferStatus = (typeof ACCOUNT_TRANSFER_STATUSES)[number];
export type ExpenseCategoryStatus = (typeof EXPENSE_CATEGORY_STATUSES)[number];
export type ExpenseVoucherStatus = (typeof EXPENSE_VOUCHER_STATUSES)[number];

// =============================================================================
// Stage 6E: Financial Reconciliation Schemas
// =============================================================================

export const RECONCILIATION_SESSION_STATUSES = [
  'draft',
  'in_review',
  'approved',
  'completed',
  'reopened',
  'cancelled',
] as const;

export const RECONCILIATION_STATEMENT_SOURCES = ['manual', 'csv_import', 'mixed'] as const;

export const RECONCILIATION_STATEMENT_ITEM_STATUSES = [
  'unmatched',
  'matched',
  'adjusted',
  'timing_difference',
  'exception_accepted',
] as const;

export const RECONCILIATION_MATCH_METHODS = ['auto_exact', 'manual'] as const;
export const RECONCILIATION_MATCH_STATUSES = ['active', 'unmatched'] as const;

export const RECONCILIATION_ADJUSTMENT_TYPES = [
  'bank_charge',
  'interest_income',
  'cash_overage',
  'cash_shortage',
  'timing_correction',
  'opening_balance_correction',
  'other',
] as const;

export const RECONCILIATION_ADJUSTMENT_DIRECTIONS = ['inflow', 'outflow'] as const;

export const RECONCILIATION_ADJUSTMENT_STATUSES = [
  'pending_approval',
  'posted',
  'rejected',
  'cancelled',
  'reversed',
] as const;

export const RECONCILIATION_ATTACHMENT_MIMES = [
  'application/pdf',
  'text/csv',
  'application/csv',
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;

const signedMoneyStringOrNumberSchema = z
  .union([z.string(), z.number()])
  .transform((val) => (typeof val === 'number' ? val.toFixed(2) : val.trim()))
  .refine(
    (val) => /^-?\d+(?:\.\d{1,2})?$/.test(val),
    'Use a valid monetary amount with up to 2 decimal places.',
  );

const nonZeroSignedMoneySchema = signedMoneyStringOrNumberSchema.refine(
  (val) => Number(val) !== 0,
  'Amount must be non-zero.',
);

export const createReconciliationSessionSchema = z
  .object({
    financialAccountId: z.string().uuid('Select a valid financial account.'),
    periodStartDate: isoDateSchema,
    periodEndDate: isoDateSchema,
    statementOpeningBalance: signedMoneyStringOrNumberSchema,
    statementClosingBalance: signedMoneyStringOrNumberSchema,
    statementSource: z.enum(RECONCILIATION_STATEMENT_SOURCES).default('manual'),
    statementReference: optionalTrimmed(120),
    notes: optionalTrimmed(1000),
  })
  .refine((d) => d.periodEndDate >= d.periodStartDate, {
    path: ['periodEndDate'],
    message: 'Period end date must be on or after period start date.',
  });

export const updateReconciliationSessionSchema = z
  .object({
    statementOpeningBalance: signedMoneyStringOrNumberSchema.optional(),
    statementClosingBalance: signedMoneyStringOrNumberSchema.optional(),
    statementReference: optionalTrimmed(120),
    notes: optionalTrimmed(1000),
  })
  .refine((d) => Object.values(d).some((v) => v !== undefined), {
    message: 'Provide at least one field to update.',
  });

export const listReconciliationSessionsQuerySchema = z.object({
  financialAccountId: z.string().uuid().optional(),
  status: z.enum(RECONCILIATION_SESSION_STATUSES).optional(),
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export const cancelReconciliationSessionSchema = z.object({
  reason: z.string().trim().min(3, 'Provide a cancellation reason (minimum 3 characters).').max(400),
});

export const uploadReconciliationAttachmentSchema = z.object({
  originalFilename: z.string().trim().min(1).max(200),
  mimeType: z.enum(RECONCILIATION_ATTACHMENT_MIMES),
  contentBase64: z.string().min(1, 'Statement attachment content is required.'),
  description: optionalTrimmed(300),
});

export const createManualStatementItemSchema = z.object({
  statementDate: isoDateSchema,
  description: z.string().trim().min(2, 'Description is required.').max(500),
  externalReference: optionalTrimmed(120),
  signedAmount: nonZeroSignedMoneySchema,
  runningBalance: signedMoneyStringOrNumberSchema.optional().nullable(),
  notes: optionalTrimmed(400),
});

export const csvColumnMappingSchema = z
  .object({
    date: z.string().trim().min(1).max(80).optional(),
    description: z.string().trim().min(1).max(80).optional(),
    amount: z.string().trim().min(1).max(80).optional(),
    debit: z.string().trim().min(1).max(80).optional(),
    credit: z.string().trim().min(1).max(80).optional(),
    externalReference: z.string().trim().min(1).max(80).optional(),
    runningBalance: z.string().trim().min(1).max(80).optional(),
  })
  .optional();

export const previewStatementCsvSchema = z.object({
  csvContent: z.string().min(1, 'CSV content is required.').max(2 * 1024 * 1024, 'CSV content exceeds 2 MB limit.'),
  originalFilename: optionalTrimmed(200),
  columnMapping: csvColumnMappingSchema,
});

export const importStatementCsvSchema = z.object({
  csvContent: z.string().min(1, 'CSV content is required.').max(2 * 1024 * 1024, 'CSV content exceeds 2 MB limit.'),
  originalFilename: optionalTrimmed(200),
  attachmentId: z.string().uuid('Invalid attachment ID.').optional().nullable(),
  columnMapping: csvColumnMappingSchema,
  saveAsAttachment: z.boolean().default(false),
  allowDuplicateFile: z.boolean().default(false),
});

export const reconciliationCandidatesQuerySchema = z.object({
  statementItemId: z.string().uuid().optional(),
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  search: z.string().trim().max(120).optional(),
  includeOutsidePeriod: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});

export const createReconciliationMatchSchema = z.object({
  statementItemId: z.string().uuid('Select a valid statement item.'),
  accountTransactionId: z.string().uuid('Select a valid book transaction.'),
  matchMethod: z.enum(RECONCILIATION_MATCH_METHODS).default('manual'),
  matchReason: optionalTrimmed(400),
});

export const unmatchReconciliationSchema = z.object({
  reason: z.string().trim().min(3, 'Provide a mandatory unmatch reason (minimum 3 characters).').max(400),
});

export const createReconciliationAdjustmentSchema = z.object({
  statementItemId: z.string().uuid('Invalid statement item ID.').optional().nullable(),
  adjustmentType: z.enum(RECONCILIATION_ADJUSTMENT_TYPES),
  direction: z.enum(RECONCILIATION_ADJUSTMENT_DIRECTIONS),
  amount: positiveMoneySchema,
  counterpartLedgerAccountId: z.string().uuid('Select an active counterpart ledger account.'),
  adjustmentDate: isoDateSchema,
  description: z.string().trim().min(3, 'Provide a clear adjustment description (minimum 3 characters).').max(400),
  idempotencyKey: optionalTrimmed(120),
});

export const submitReconciliationSessionSchema = z.object({
  reason: optionalTrimmed(400),
  supersedesRequestId: z.string().uuid().optional().nullable(),
});

export const completeReconciliationSessionSchema = z.object({
  notes: optionalTrimmed(400),
});

export const requestReconciliationReopenSchema = z.object({
  reason: z.string().trim().min(3, 'Provide a documented reopen reason (minimum 3 characters).').max(400),
});

export const reconDecisionReasonSchema = z.object({
  reason: optionalTrimmed(400),
});

export const reconRejectReasonSchema = z.object({
  reason: z.string().trim().min(3, 'Provide a rejection reason (minimum 3 characters).').max(400),
});

export type ReconciliationSessionStatus = (typeof RECONCILIATION_SESSION_STATUSES)[number];
export type ReconciliationStatementSource = (typeof RECONCILIATION_STATEMENT_SOURCES)[number];
export type ReconciliationStatementItemStatus = (typeof RECONCILIATION_STATEMENT_ITEM_STATUSES)[number];
export type ReconciliationMatchMethod = (typeof RECONCILIATION_MATCH_METHODS)[number];
export type ReconciliationMatchStatus = (typeof RECONCILIATION_MATCH_STATUSES)[number];
export type ReconciliationAdjustmentType = (typeof RECONCILIATION_ADJUSTMENT_TYPES)[number];
export type ReconciliationAdjustmentDirection = (typeof RECONCILIATION_ADJUSTMENT_DIRECTIONS)[number];
export type ReconciliationAdjustmentStatus = (typeof RECONCILIATION_ADJUSTMENT_STATUSES)[number];

// ---- Stage 6F Part 1 CSV Payment Import Schemas ----

export const PAYMENT_IMPORT_BATCH_STATUSES = [
  'previewed',
  'blocked',
  'executed',
  'failed',
  'cancelled',
] as const;

export const PAYMENT_IMPORT_ROW_VALIDATION_STATUSES = ['valid', 'invalid', 'duplicate'] as const;

export const PAYMENT_IMPORT_ROW_PROCESSING_STATUSES = [
  'pending',
  'committed',
  'rolled_back',
  'skipped_blocked',
] as const;

export const previewPaymentImportSchema = z.object({
  originalFilename: z
    .string()
    .trim()
    .min(1, 'Provide a CSV filename.')
    .max(255, 'Filename must be 255 characters or fewer.'),
  contentBase64: z
    .string()
    .trim()
    .min(1, 'CSV file content is required.')
    .max(4_000_000, 'Encoded CSV payload exceeds maximum allowed size.'),
  financialAccountId: z.string().uuid('Select a valid active financial account.'),
  importDate: isoDateSchema,
  defaultPaymentMethod: z.enum(PAYMENT_METHODS).default('bank_transfer'),
  idempotencyKey: optionalTrimmed(120),
});

export const executePaymentImportSchema = z.object({
  confirmExecution: z.literal(true, {
    message: 'Explicit execution confirmation is required.',
  }),
  expectedCsvSha256: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-f0-9]{64}$/, 'Expected CSV SHA-256 hash must be a 64-character hex string.'),
  idempotencyKey: optionalTrimmed(120),
});

export const cancelPaymentImportBatchSchema = z.object({
  reason: z
    .string()
    .trim()
    .min(3, 'Provide a cancellation reason (minimum 3 characters).')
    .max(400),
});

export const listPaymentImportBatchesQuerySchema = z.object({
  status: z.enum(PAYMENT_IMPORT_BATCH_STATUSES).optional(),
  financialAccountId: z.string().uuid('Invalid financial account ID.').optional(),
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export type PaymentImportBatchStatus = (typeof PAYMENT_IMPORT_BATCH_STATUSES)[number];
export type PaymentImportRowValidationStatus = (typeof PAYMENT_IMPORT_ROW_VALIDATION_STATUSES)[number];
export type PaymentImportRowProcessingStatus = (typeof PAYMENT_IMPORT_ROW_PROCESSING_STATUSES)[number];
export type PreviewPaymentImportInput = z.infer<typeof previewPaymentImportSchema>;
export type ExecutePaymentImportInput = z.infer<typeof executePaymentImportSchema>;
export type CancelPaymentImportBatchInput = z.infer<typeof cancelPaymentImportBatchSchema>;
export type ListPaymentImportBatchesQuery = z.infer<typeof listPaymentImportBatchesQuerySchema>;

// ---- Stage 6F Part 2 Row Inspection & Processing Results Schemas ----

export const listPaymentImportRowsQuerySchema = z.object({
  validationStatus: z.enum(PAYMENT_IMPORT_ROW_VALIDATION_STATUSES).optional(),
  processingStatus: z.enum(PAYMENT_IMPORT_ROW_PROCESSING_STATUSES).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

export const paymentImportRowParamsSchema = z.object({
  id: z.string().uuid('Invalid import batch ID.'),
  rowNumber: z.coerce
    .number()
    .int('Row number must be a whole integer.')
    .min(2, 'CSV data row numbers start at 2 (row 1 is the header).')
    .max(10_000, 'Row number exceeds permitted import range.'),
});

export type ListPaymentImportRowsQuery = z.infer<typeof listPaymentImportRowsQuerySchema>;
export type PaymentImportRowParams = z.infer<typeof paymentImportRowParamsSchema>;

// ---- Stage 6G Part 1 Legacy Financial Cutover Foundation Schemas ----

export const CUTOVER_TYPES = [
  'comprehensive_dry_run',
  'invoices_row_bridge',
  'payments_row_bridge',
  'waivers_row_bridge',
  'allocations_row_bridge',
  'opening_balance_receivables',
  'opening_balance_unallocated',
  'opening_balance_wallet',
  'opening_balance_refund_liability',
  'opening_balance_financial_accounts',
] as const;

export const CUTOVER_SOURCE_TABLES = [
  'multiple',
  'student_fee_invoices',
  'fee_payments',
  'fee_waivers',
  'payment_allocations',
  'student_credit_wallets',
  'finance_refunds',
  'financial_accounts',
] as const;

export const CUTOVER_TARGET_SCOPES = ['dry_run_only', 'gl_posted', 'opening_balance'] as const;

export const CUTOVER_BATCH_STATUSES = [
  'draft',
  'previewed',
  'pending_approval',
  'approved',
  'executing',
  'completed',
  'failed',
  'rejected',
  'cancelled',
] as const;

export const CUTOVER_CLASSIFICATIONS = [
  'eligible_row_level_bridge',
  'opening_balance_required',
  'already_gl_posted',
  'ineligible_missing_source_data',
  'duplicate_source_record',
  'requires_manual_review',
] as const;

export const CUTOVER_ELIGIBILITY_STATUSES = [
  'eligible',
  'opening_balance',
  'excluded',
  'manual_review',
] as const;

export const CUTOVER_ROW_PROCESSING_STATUSES = [
  'pending',
  'migrated',
  'skipped',
  'rolled_back',
  'failed',
] as const;

export const CUTOVER_SOURCE_RECORD_TYPES = [
  'student_fee_invoice',
  'fee_payment',
  'fee_waiver',
  'payment_allocation',
  'student_credit_wallet',
  'finance_refund',
  'financial_account',
] as const;

export const OPENING_BALANCE_CATEGORIES = [
  'student_receivables',
  'unallocated_receipts',
  'student_credit_wallets',
  'refund_liabilities',
  'financial_account_cash_bank_mfs',
  'offset_opening_equity',
] as const;

export const OPENING_BALANCE_STATUSES = [
  'draft',
  'pending_approval',
  'approved',
  'posted',
  'rejected',
  'cancelled',
] as const;

export const previewLegacyCutoverSchema = z
  .object({
    cutoverType: z.enum(CUTOVER_TYPES).default('comprehensive_dry_run'),
    cutoverDate: isoDateSchema,
    academicYearId: z.string().uuid('Select a valid academic year.').optional().nullable(),
    sourcePeriodStart: isoDateSchema.optional().nullable(),
    sourcePeriodEnd: isoDateSchema.optional().nullable(),
    idempotencyKey: optionalTrimmed(120),
  })
  .refine(
    (d) =>
      !d.sourcePeriodStart ||
      !d.sourcePeriodEnd ||
      d.sourcePeriodEnd >= d.sourcePeriodStart,
    {
      path: ['sourcePeriodEnd'],
      message: 'Source period end date must be on or after start date.',
    },
  );

export const submitCutoverApprovalSchema = z.object({
  reason: z
    .string()
    .trim()
    .min(5, 'Provide a clear approval submission reason (minimum 5 characters).')
    .max(500),
});

export const cancelCutoverBatchSchema = z.object({
  reason: z
    .string()
    .trim()
    .min(3, 'Provide a cancellation reason (minimum 3 characters).')
    .max(400),
});

export const listCutoverBatchesQuerySchema = z.object({
  cutoverType: z.enum(CUTOVER_TYPES).optional(),
  status: z.enum(CUTOVER_BATCH_STATUSES).optional(),
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export const listCutoverRowsQuerySchema = z.object({
  classification: z.enum(CUTOVER_CLASSIFICATIONS).optional(),
  eligibilityStatus: z.enum(CUTOVER_ELIGIBILITY_STATUSES).optional(),
  sourceRecordType: z.enum(CUTOVER_SOURCE_RECORD_TYPES).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

export type CutoverType = (typeof CUTOVER_TYPES)[number];
export type CutoverSourceTable = (typeof CUTOVER_SOURCE_TABLES)[number];
export type CutoverTargetScope = (typeof CUTOVER_TARGET_SCOPES)[number];
export type CutoverBatchStatus = (typeof CUTOVER_BATCH_STATUSES)[number];
export type CutoverClassification = (typeof CUTOVER_CLASSIFICATIONS)[number];
export type CutoverEligibilityStatus = (typeof CUTOVER_ELIGIBILITY_STATUSES)[number];
export type CutoverRowProcessingStatus = (typeof CUTOVER_ROW_PROCESSING_STATUSES)[number];
export type CutoverSourceRecordType = (typeof CUTOVER_SOURCE_RECORD_TYPES)[number];
export type OpeningBalanceCategory = (typeof OPENING_BALANCE_CATEGORIES)[number];
export type OpeningBalanceStatus = (typeof OPENING_BALANCE_STATUSES)[number];
export type PreviewLegacyCutoverInput = z.infer<typeof previewLegacyCutoverSchema>;
export type SubmitCutoverApprovalInput = z.infer<typeof submitCutoverApprovalSchema>;
export type CancelCutoverBatchInput = z.infer<typeof cancelCutoverBatchSchema>;
export type ListCutoverBatchesQuery = z.infer<typeof listCutoverBatchesQuerySchema>;
export type ListCutoverRowsQuery = z.infer<typeof listCutoverRowsQuerySchema>;

// ---- Stage 6G Part 2 Guarded Legacy Cutover Execution Schemas ----

export const CUTOVER_EXECUTION_STATUSES = ['running', 'completed', 'failed'] as const;

export const CUTOVER_EXECUTION_ENTRY_STATUSES = [
  'posted',
  'opening_balance_posted',
  'skipped_already_posted',
  'skipped_duplicate',
  'blocked',
] as const;

export const CUTOVER_EXECUTION_CONFIRMATION_PHRASE = 'EXECUTE APPROVED CUTOVER' as const;

export const createCutoverBackupAttestationSchema = z
  .object({
    backupReference: z
      .string()
      .trim()
      .min(3, 'Provide a backup reference identifier (minimum 3 characters).')
      .max(200, 'Backup reference cannot exceed 200 characters.'),
    backupVerifiedConfirmed: z.literal(true, {
      error: 'Explicit operator confirmation that the backup was independently verified is required.',
    }),
    attestationNote: optionalTrimmed(500),
  })
  .strict();

export const executeCutoverBatchSchema = z
  .object({
    idempotencyKey: z
      .string()
      .trim()
      .min(8, 'Provide a unique idempotency key (minimum 8 characters).')
      .max(160, 'Idempotency key cannot exceed 160 characters.')
      .regex(/^[a-zA-Z0-9._:-]+$/, 'Idempotency key may only contain letters, digits, ., _, :, and -.'),
    confirmationPhrase: z.literal(CUTOVER_EXECUTION_CONFIRMATION_PHRASE, {
      error: `Type "${CUTOVER_EXECUTION_CONFIRMATION_PHRASE}" to confirm guarded cutover execution.`,
    }),
  })
  .strict();

export const cutoverExecutionAvailabilityQuerySchema = z.object({
  batchId: z.string().uuid('Invalid cutover batch ID.').optional(),
});

export const cutoverExecutionParamsSchema = z.object({
  executionId: z.string().uuid('Invalid cutover execution ID.'),
});

export const listCutoverExecutionsQuerySchema = z.object({
  status: z.enum(CUTOVER_EXECUTION_STATUSES).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export const listCutoverExecutionEntriesQuerySchema = z.object({
  entryStatus: z.enum(CUTOVER_EXECUTION_ENTRY_STATUSES).optional(),
  sourceRecordType: z.enum(CUTOVER_SOURCE_RECORD_TYPES).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

export type CutoverExecutionStatus = (typeof CUTOVER_EXECUTION_STATUSES)[number];
export type CutoverExecutionEntryStatus = (typeof CUTOVER_EXECUTION_ENTRY_STATUSES)[number];
export type CreateCutoverBackupAttestationInput = z.infer<typeof createCutoverBackupAttestationSchema>;
export type ExecuteCutoverBatchInput = z.infer<typeof executeCutoverBatchSchema>;
export type ListCutoverExecutionsQuery = z.infer<typeof listCutoverExecutionsQuerySchema>;
export type ListCutoverExecutionEntriesQuery = z.infer<typeof listCutoverExecutionEntriesQuerySchema>;
