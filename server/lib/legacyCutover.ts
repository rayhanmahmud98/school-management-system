import crypto from 'node:crypto';
import type {
  CutoverClassification,
  CutoverEligibilityStatus,
  CutoverSourceRecordType,
  CutoverSourceTable,
  CutoverTargetScope,
  CutoverType,
} from '../../shared/schemas/finance.ts';
import { AppError } from './errors.ts';
import { fromMinorUnits, toMinorUnits } from './money.ts';

export const STAGE6G_CUTOVER_PERMISSIONS = [
  'finance.cutover.read',
  'finance.cutover.manage',
  'finance.cutover.approve',
  'finance.cutover.execute',
] as const;

export type Stage6gCutoverPermission = (typeof STAGE6G_CUTOVER_PERMISSIONS)[number];

/**
 * Exact permission guard for Stage 6G legacy cutover operations.
 * Students and parents are unconditionally denied; zero fallback permissions exist.
 */
export function hasStage6gCutoverPermission(
  role: string,
  permissions: ReadonlyArray<string>,
  required: Stage6gCutoverPermission,
): boolean {
  if (role === 'student' || role === 'parent') return false;
  if (role === 'admin') return true;
  return permissions.includes(required);
}

export function resolveCutoverScope(cutoverType: CutoverType): {
  sourceTable: CutoverSourceTable;
  targetAccountingScope: CutoverTargetScope;
} {
  switch (cutoverType) {
    case 'comprehensive_dry_run':
      return { sourceTable: 'multiple', targetAccountingScope: 'dry_run_only' };
    case 'invoices_row_bridge':
      return { sourceTable: 'student_fee_invoices', targetAccountingScope: 'gl_posted' };
    case 'payments_row_bridge':
      return { sourceTable: 'fee_payments', targetAccountingScope: 'gl_posted' };
    case 'waivers_row_bridge':
      return { sourceTable: 'fee_waivers', targetAccountingScope: 'gl_posted' };
    case 'allocations_row_bridge':
      return { sourceTable: 'payment_allocations', targetAccountingScope: 'gl_posted' };
    case 'opening_balance_receivables':
      return { sourceTable: 'student_fee_invoices', targetAccountingScope: 'opening_balance' };
    case 'opening_balance_unallocated':
      return { sourceTable: 'fee_payments', targetAccountingScope: 'opening_balance' };
    case 'opening_balance_wallet':
      return { sourceTable: 'student_credit_wallets', targetAccountingScope: 'opening_balance' };
    case 'opening_balance_refund_liability':
      return { sourceTable: 'finance_refunds', targetAccountingScope: 'opening_balance' };
    case 'opening_balance_financial_accounts':
      return { sourceTable: 'financial_accounts', targetAccountingScope: 'opening_balance' };
  }
}

export function formatCutoverBatchNumber(year: string, seq: number): string {
  return `CUT-${year}-${String(seq).padStart(6, '0')}`;
}

export function formatOpeningBalanceRef(year: string, seq: number): string {
  return `OBC-${year}-${String(seq).padStart(6, '0')}`;
}

export function eligibilityForClassification(
  classification: CutoverClassification,
): CutoverEligibilityStatus {
  switch (classification) {
    case 'eligible_row_level_bridge':
      return 'eligible';
    case 'opening_balance_required':
      return 'opening_balance';
    case 'already_gl_posted':
    case 'ineligible_missing_source_data':
    case 'duplicate_source_record':
      return 'excluded';
    case 'requires_manual_review':
      return 'manual_review';
  }
}

function safeMinor(amount: string | number | null | undefined): bigint | null {
  if (amount === null || amount === undefined || amount === '') return null;
  try {
    return toMinorUnits(amount);
  } catch {
    return null;
  }
}

function normalizeText(v: string | null | undefined): string {
  return (v ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

export function computeCutoverSourceFingerprint(params: {
  sourceRecordType: CutoverSourceRecordType;
  sourceRecordId: string;
  sourceReference?: string | null;
  sourceDate?: string | null;
  amount?: string | number | null;
  studentId?: string | null;
  financialAccountId?: string | null;
}): string {
  const minor = safeMinor(params.amount);
  const canonical = JSON.stringify({
    type: params.sourceRecordType,
    id: params.sourceRecordId.toLowerCase(),
    ref: normalizeText(params.sourceReference),
    date: (params.sourceDate ?? '').slice(0, 10),
    minor: minor !== null ? minor.toString() : null,
    student: (params.studentId ?? '').toLowerCase(),
    account: (params.financialAccountId ?? '').toLowerCase(),
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export interface ClassifiedCutoverRow {
  sourceRecordId: string;
  sourceRecordType: CutoverSourceRecordType;
  sourceReference: string | null;
  sourceDate: string | null;
  sourceAmount: string;
  studentId: string | null;
  financialAccountId: string | null;
  targetDebitAccountCode: string | null;
  targetCreditAccountCode: string | null;
  proposedDebitAmount: string;
  proposedCreditAmount: string;
  classification: CutoverClassification;
  eligibilityStatus: CutoverEligibilityStatus;
  exclusionReason: string | null;
  sourceFingerprint: string;
  sourceSnapshot: Record<string, unknown>;
}

export interface CutoverContext {
  cutoverDate: string;
  hasOpenFiscalPeriodForDate: (isoDate: string) => boolean;
  existingMigratedSourceKeys: ReadonlySet<string>;
  existingLegacyBridgeJournalIds: ReadonlySet<string>;
  seenReferencesInBatch: Set<string>;
  seenFingerprintsInBatch: Set<string>;
  financialAccountControlCodeById?: ReadonlyMap<string, string>;
}

function sourceKey(type: CutoverSourceRecordType, id: string): string {
  return `${type}:${id.toLowerCase()}`;
}

export function assertNoLegacyGlDoubleCount(params: {
  sourceRecordType: CutoverSourceRecordType;
  sourceRecordId: string;
  accountingStatus: string | null | undefined;
  journalEntryId: string | null | undefined;
  existingLegacyBridgeJournalIds: ReadonlySet<string>;
  existingMigratedSourceKeys: ReadonlySet<string>;
}): { safe: boolean; reason: string | null } {
  if (params.accountingStatus === 'gl_posted' || Boolean(params.journalEntryId)) {
    return { safe: false, reason: 'Record is already GL-posted with an authoritative journal entry.' };
  }
  const key = sourceKey(params.sourceRecordType, params.sourceRecordId);
  if (params.existingMigratedSourceKeys.has(key)) {
    return { safe: false, reason: 'Source record has already been migrated in a previous cutover batch.' };
  }
  if (params.existingLegacyBridgeJournalIds.has(params.sourceRecordId.toLowerCase())) {
    return { safe: false, reason: 'A legacy_bridge journal entry already exists for this source record.' };
  }
  return { safe: true, reason: null };
}

function finalizeRow(
  base: Omit<ClassifiedCutoverRow, 'eligibilityStatus' | 'proposedDebitAmount' | 'proposedCreditAmount'>,
): ClassifiedCutoverRow {
  const eligibilityStatus = eligibilityForClassification(base.classification);
  const amountMinor = safeMinor(base.sourceAmount) ?? 0n;
  const postsJournal =
    (base.classification === 'eligible_row_level_bridge' ||
      base.classification === 'opening_balance_required') &&
    amountMinor > 0n &&
    base.targetDebitAccountCode !== null &&
    base.targetCreditAccountCode !== null;

  return {
    ...base,
    eligibilityStatus,
    proposedDebitAmount: postsJournal ? fromMinorUnits(amountMinor) : '0.00',
    proposedCreditAmount: postsJournal ? fromMinorUnits(amountMinor) : '0.00',
  };
}

export interface LegacyInvoiceSource {
  id: string;
  invoiceNumber: string;
  studentId: string | null;
  academicYearId: string | null;
  issueDate: string | null;
  status: string;
  subtotalAmount: string | null;
  discountAmount: string | null;
  netAmount: string | null;
  paidAmount: string | null;
  balanceAmount: string | null;
  accountingStatus: string | null;
  recognitionJournalEntryId: string | null;
  itemsSumAmount: string | null;
  itemCount: number;
  allCategoriesMappedToRevenueAccount: boolean;
}

export function classifyLegacyInvoice(
  inv: LegacyInvoiceSource,
  ctx: CutoverContext,
): ClassifiedCutoverRow {
  const netMinor = safeMinor(inv.netAmount);
  const subtotalMinor = safeMinor(inv.subtotalAmount);
  const discountMinor = safeMinor(inv.discountAmount) ?? 0n;
  const paidMinor = safeMinor(inv.paidAmount) ?? 0n;
  const balanceMinor = safeMinor(inv.balanceAmount) ?? 0n;
  const itemsSumMinor = safeMinor(inv.itemsSumAmount) ?? 0n;
  const sourceAmount =
    inv.status === 'cancelled'
      ? '0.00'
      : fromMinorUnits(balanceMinor > 0n ? balanceMinor : (netMinor ?? 0n));
  const fingerprint = computeCutoverSourceFingerprint({
    sourceRecordType: 'student_fee_invoice',
    sourceRecordId: inv.id,
    sourceReference: inv.invoiceNumber,
    sourceDate: inv.issueDate,
    amount: netMinor !== null ? fromMinorUnits(netMinor) : '0.00',
    studentId: inv.studentId,
  });

  const baseSnapshot = {
    invoiceNumber: inv.invoiceNumber,
    status: inv.status,
    accountingStatus: inv.accountingStatus,
    itemCount: inv.itemCount,
    netAmount: inv.netAmount,
    paidAmount: inv.paidAmount,
    balanceAmount: inv.balanceAmount,
  };

  // 1. Already GL-posted or previously bridged
  const guard = assertNoLegacyGlDoubleCount({
    sourceRecordType: 'student_fee_invoice',
    sourceRecordId: inv.id,
    accountingStatus: inv.accountingStatus,
    journalEntryId: inv.recognitionJournalEntryId,
    existingLegacyBridgeJournalIds: ctx.existingLegacyBridgeJournalIds,
    existingMigratedSourceKeys: ctx.existingMigratedSourceKeys,
  });
  if (!guard.safe) {
    const cls: CutoverClassification =
      inv.accountingStatus === 'gl_posted' || inv.recognitionJournalEntryId
        ? 'already_gl_posted'
        : 'duplicate_source_record';
    return finalizeRow({
      sourceRecordId: inv.id,
      sourceRecordType: 'student_fee_invoice',
      sourceReference: inv.invoiceNumber,
      sourceDate: inv.issueDate,
      sourceAmount: netMinor !== null && netMinor >= 0n ? fromMinorUnits(netMinor) : '0.00',
      studentId: inv.studentId,
      financialAccountId: null,
      targetDebitAccountCode: null,
      targetCreditAccountCode: null,
      classification: cls,
      exclusionReason: guard.reason,
      sourceFingerprint: fingerprint,
      sourceSnapshot: baseSnapshot,
    });
  }

  // 2. Duplicate within the preview batch
  const refKey = `inv:${normalizeText(inv.invoiceNumber)}`;
  if (ctx.seenReferencesInBatch.has(refKey) || ctx.seenFingerprintsInBatch.has(fingerprint)) {
    return finalizeRow({
      sourceRecordId: inv.id,
      sourceRecordType: 'student_fee_invoice',
      sourceReference: inv.invoiceNumber,
      sourceDate: inv.issueDate,
      sourceAmount,
      studentId: inv.studentId,
      financialAccountId: null,
      targetDebitAccountCode: null,
      targetCreditAccountCode: null,
      classification: 'duplicate_source_record',
      exclusionReason: `Duplicate invoice reference '${inv.invoiceNumber}' or source fingerprint in cutover batch.`,
      sourceFingerprint: fingerprint,
      sourceSnapshot: baseSnapshot,
    });
  }
  ctx.seenReferencesInBatch.add(refKey);
  ctx.seenFingerprintsInBatch.add(fingerprint);

  // 3. Cancelled or incomplete source data
  if (inv.status === 'cancelled') {
    return finalizeRow({
      sourceRecordId: inv.id,
      sourceRecordType: 'student_fee_invoice',
      sourceReference: inv.invoiceNumber,
      sourceDate: inv.issueDate,
      sourceAmount: '0.00',
      studentId: inv.studentId,
      financialAccountId: null,
      targetDebitAccountCode: null,
      targetCreditAccountCode: null,
      classification: 'ineligible_missing_source_data',
      exclusionReason: 'Cancelled invoices carry zero accounting receivable and are excluded from GL bridge.',
      sourceFingerprint: fingerprint,
      sourceSnapshot: baseSnapshot,
    });
  }

  if (
    !inv.studentId ||
    !inv.academicYearId ||
    !inv.issueDate ||
    subtotalMinor === null ||
    netMinor === null ||
    subtotalMinor <= 0n ||
    netMinor < 0n ||
    inv.itemCount <= 0
  ) {
    return finalizeRow({
      sourceRecordId: inv.id,
      sourceRecordType: 'student_fee_invoice',
      sourceReference: inv.invoiceNumber,
      sourceDate: inv.issueDate,
      sourceAmount: netMinor !== null && netMinor > 0n ? fromMinorUnits(netMinor) : '0.00',
      studentId: inv.studentId,
      financialAccountId: null,
      targetDebitAccountCode: null,
      targetCreditAccountCode: null,
      classification: 'ineligible_missing_source_data',
      exclusionReason: 'Missing student, academic year, issue date, positive amount, or line items.',
      sourceFingerprint: fingerprint,
      sourceSnapshot: baseSnapshot,
    });
  }

  // 4. Arithmetic / integrity anomalies require manual review
  if (
    inv.accountingStatus === 'verified_legacy' ||
    subtotalMinor - discountMinor !== netMinor ||
    netMinor - paidMinor !== balanceMinor ||
    itemsSumMinor !== subtotalMinor
  ) {
    return finalizeRow({
      sourceRecordId: inv.id,
      sourceRecordType: 'student_fee_invoice',
      sourceReference: inv.invoiceNumber,
      sourceDate: inv.issueDate,
      sourceAmount: fromMinorUnits(balanceMinor > 0n ? balanceMinor : netMinor),
      studentId: inv.studentId,
      financialAccountId: null,
      targetDebitAccountCode: null,
      targetCreditAccountCode: null,
      classification: 'requires_manual_review',
      exclusionReason:
        inv.accountingStatus === 'verified_legacy'
          ? 'Invoice is marked verified_legacy and requires explicit accounting review before any cutover posting.'
          : 'Invoice arithmetic or line-item subtotal mismatch detected; manual review required.',
      sourceFingerprint: fingerprint,
      sourceSnapshot: baseSnapshot,
    });
  }

  // 5. Historical invoices missing category-to-revenue mapping or outside open fiscal periods
  //    or partially settled pre-cutover -> opening balance required instead of fabricated history.
  if (
    !inv.allCategoriesMappedToRevenueAccount ||
    !ctx.hasOpenFiscalPeriodForDate(inv.issueDate)
  ) {
    if (balanceMinor > 0n) {
      return finalizeRow({
        sourceRecordId: inv.id,
        sourceRecordType: 'student_fee_invoice',
        sourceReference: inv.invoiceNumber,
        sourceDate: inv.issueDate,
        sourceAmount: fromMinorUnits(balanceMinor),
        studentId: inv.studentId,
        financialAccountId: null,
        targetDebitAccountCode: '1100',
        targetCreditAccountCode: '3000',
        classification: 'opening_balance_required',
        exclusionReason: !inv.allCategoriesMappedToRevenueAccount
          ? 'Historical line items lack complete fee-category to GL revenue mapping; carry outstanding receivable via reconciled opening balance (DR 1100 / CR 3000).'
          : 'Invoice issue date falls outside an open fiscal period; carry outstanding receivable via reconciled cutover opening balance (DR 1100 / CR 3000).',
        sourceFingerprint: fingerprint,
        sourceSnapshot: baseSnapshot,
      });
    }
    return finalizeRow({
      sourceRecordId: inv.id,
      sourceRecordType: 'student_fee_invoice',
      sourceReference: inv.invoiceNumber,
      sourceDate: inv.issueDate,
      sourceAmount: '0.00',
      studentId: inv.studentId,
      financialAccountId: null,
      targetDebitAccountCode: null,
      targetCreditAccountCode: null,
      classification: 'ineligible_missing_source_data',
      exclusionReason: 'Fully settled historical invoice outside open fiscal period carries zero open receivable balance.',
      sourceFingerprint: fingerprint,
      sourceSnapshot: baseSnapshot,
    });
  }

  // 6. Complete, balanced, open-period legacy_unposted invoice -> eligible for row-level bridge
  return finalizeRow({
    sourceRecordId: inv.id,
    sourceRecordType: 'student_fee_invoice',
    sourceReference: inv.invoiceNumber,
    sourceDate: inv.issueDate,
    sourceAmount: fromMinorUnits(netMinor),
    studentId: inv.studentId,
    financialAccountId: null,
    targetDebitAccountCode: '1100',
    targetCreditAccountCode: '4000',
    classification: 'eligible_row_level_bridge',
    exclusionReason: null,
    sourceFingerprint: fingerprint,
    sourceSnapshot: baseSnapshot,
  });
}

export interface LegacyPaymentSource {
  id: string;
  receiptNumber: string | null;
  studentId: string | null;
  invoiceId: string | null;
  financialAccountId: string | null;
  amount: string | null;
  unallocatedAmount: string | null;
  paymentMethod: string | null;
  paymentDate: string | null;
  status: string;
  accountingStatus: string | null;
  journalEntryId: string | null;
}

export function classifyLegacyPayment(
  pay: LegacyPaymentSource,
  ctx: CutoverContext,
): ClassifiedCutoverRow {
  const amtMinor = safeMinor(pay.amount);
  const unallocMinor = safeMinor(pay.unallocatedAmount) ?? 0n;
  const safeAmt = amtMinor !== null && amtMinor > 0n ? fromMinorUnits(amtMinor) : '0.00';
  const fingerprint = computeCutoverSourceFingerprint({
    sourceRecordType: 'fee_payment',
    sourceRecordId: pay.id,
    sourceReference: pay.receiptNumber,
    sourceDate: pay.paymentDate,
    amount: safeAmt,
    studentId: pay.studentId,
    financialAccountId: pay.financialAccountId,
  });
  const baseSnapshot = {
    receiptNumber: pay.receiptNumber,
    status: pay.status,
    paymentMethod: pay.paymentMethod,
    accountingStatus: pay.accountingStatus,
    hasFinancialAccount: Boolean(pay.financialAccountId),
    unallocatedAmount: pay.unallocatedAmount,
  };

  // 1. Already GL-posted or previously bridged
  const guard = assertNoLegacyGlDoubleCount({
    sourceRecordType: 'fee_payment',
    sourceRecordId: pay.id,
    accountingStatus: pay.accountingStatus,
    journalEntryId: pay.journalEntryId,
    existingLegacyBridgeJournalIds: ctx.existingLegacyBridgeJournalIds,
    existingMigratedSourceKeys: ctx.existingMigratedSourceKeys,
  });
  if (!guard.safe) {
    return finalizeRow({
      sourceRecordId: pay.id,
      sourceRecordType: 'fee_payment',
      sourceReference: pay.receiptNumber,
      sourceDate: pay.paymentDate,
      sourceAmount: safeAmt,
      studentId: pay.studentId,
      financialAccountId: pay.financialAccountId,
      targetDebitAccountCode: null,
      targetCreditAccountCode: null,
      classification:
        pay.accountingStatus === 'gl_posted' || pay.journalEntryId
          ? 'already_gl_posted'
          : 'duplicate_source_record',
      exclusionReason: guard.reason,
      sourceFingerprint: fingerprint,
      sourceSnapshot: baseSnapshot,
    });
  }

  // 2. Duplicate check within batch
  const refKey = pay.receiptNumber ? `pay:${normalizeText(pay.receiptNumber)}` : '';
  if ((refKey && ctx.seenReferencesInBatch.has(refKey)) || ctx.seenFingerprintsInBatch.has(fingerprint)) {
    return finalizeRow({
      sourceRecordId: pay.id,
      sourceRecordType: 'fee_payment',
      sourceReference: pay.receiptNumber,
      sourceDate: pay.paymentDate,
      sourceAmount: safeAmt,
      studentId: pay.studentId,
      financialAccountId: pay.financialAccountId,
      targetDebitAccountCode: null,
      targetCreditAccountCode: null,
      classification: 'duplicate_source_record',
      exclusionReason: `Duplicate payment receipt '${pay.receiptNumber ?? pay.id}' or source fingerprint detected.`,
      sourceFingerprint: fingerprint,
      sourceSnapshot: baseSnapshot,
    });
  }
  if (refKey) ctx.seenReferencesInBatch.add(refKey);
  ctx.seenFingerprintsInBatch.add(fingerprint);

  // 3. Reversed or missing core source data
  if (pay.status === 'reversed') {
    return finalizeRow({
      sourceRecordId: pay.id,
      sourceRecordType: 'fee_payment',
      sourceReference: pay.receiptNumber,
      sourceDate: pay.paymentDate,
      sourceAmount: '0.00',
      studentId: pay.studentId,
      financialAccountId: pay.financialAccountId,
      targetDebitAccountCode: null,
      targetCreditAccountCode: null,
      classification: 'ineligible_missing_source_data',
      exclusionReason: 'Reversed legacy payment carries zero net collection and must not be bridged as cash inflow.',
      sourceFingerprint: fingerprint,
      sourceSnapshot: baseSnapshot,
    });
  }

  if (!pay.studentId || !pay.receiptNumber || !pay.paymentDate || amtMinor === null || amtMinor <= 0n) {
    return finalizeRow({
      sourceRecordId: pay.id,
      sourceRecordType: 'fee_payment',
      sourceReference: pay.receiptNumber,
      sourceDate: pay.paymentDate,
      sourceAmount: safeAmt,
      studentId: pay.studentId,
      financialAccountId: pay.financialAccountId,
      targetDebitAccountCode: null,
      targetCreditAccountCode: null,
      classification: 'ineligible_missing_source_data',
      exclusionReason: 'Missing student, receipt number, payment date, or valid positive amount.',
      sourceFingerprint: fingerprint,
      sourceSnapshot: baseSnapshot,
    });
  }

  // 4. Verified legacy or partially refunded -> manual review
  if (pay.accountingStatus === 'verified_legacy' || pay.status === 'partially_refunded' || pay.status === 'refunded') {
    return finalizeRow({
      sourceRecordId: pay.id,
      sourceRecordType: 'fee_payment',
      sourceReference: pay.receiptNumber,
      sourceDate: pay.paymentDate,
      sourceAmount: safeAmt,
      studentId: pay.studentId,
      financialAccountId: pay.financialAccountId,
      targetDebitAccountCode: null,
      targetCreditAccountCode: null,
      classification: 'requires_manual_review',
      exclusionReason: 'Payment is marked verified_legacy or refunded; requires manual accounting verification.',
      sourceFingerprint: fingerprint,
      sourceSnapshot: baseSnapshot,
    });
  }

  // 5. Missing physical financial account (standard for historical 008 payments)
  //    Never fabricate a cash/bank account — require reconciled opening balance instead.
  if (!pay.financialAccountId) {
    if (unallocMinor > 0n) {
      return finalizeRow({
        sourceRecordId: pay.id,
        sourceRecordType: 'fee_payment',
        sourceReference: pay.receiptNumber,
        sourceDate: pay.paymentDate,
        sourceAmount: fromMinorUnits(unallocMinor),
        studentId: pay.studentId,
        financialAccountId: null,
        targetDebitAccountCode: '3000',
        targetCreditAccountCode: '2100',
        classification: 'opening_balance_required',
        exclusionReason:
          'Legacy payment lacks physical financial_account_id; do not fabricate bank/cash history. Reconcile unallocated liability via opening balance (DR 3000 / CR 2100).',
        sourceFingerprint: fingerprint,
        sourceSnapshot: baseSnapshot,
      });
    }
    return finalizeRow({
      sourceRecordId: pay.id,
      sourceRecordType: 'fee_payment',
      sourceReference: pay.receiptNumber,
      sourceDate: pay.paymentDate,
      sourceAmount: safeAmt,
      studentId: pay.studentId,
      financialAccountId: null,
      targetDebitAccountCode: null,
      targetCreditAccountCode: null,
      classification: 'opening_balance_required',
      exclusionReason:
        'Historical payment lacks financial_account_id (008 schema). Reconcile physical cash/bank/MFS balance via verified opening balances rather than fabricating row-level cash movements.',
      sourceFingerprint: fingerprint,
      sourceSnapshot: baseSnapshot,
    });
  }

  if (!ctx.hasOpenFiscalPeriodForDate(pay.paymentDate)) {
    return finalizeRow({
      sourceRecordId: pay.id,
      sourceRecordType: 'fee_payment',
      sourceReference: pay.receiptNumber,
      sourceDate: pay.paymentDate,
      sourceAmount: safeAmt,
      studentId: pay.studentId,
      financialAccountId: pay.financialAccountId,
      targetDebitAccountCode: null,
      targetCreditAccountCode: null,
      classification: 'opening_balance_required',
      exclusionReason: 'Payment date falls outside an open fiscal period; reconcile via cutover opening balance.',
      sourceFingerprint: fingerprint,
      sourceSnapshot: baseSnapshot,
    });
  }

  const debitCode =
    ctx.financialAccountControlCodeById?.get(pay.financialAccountId) ?? '1010';
  return finalizeRow({
    sourceRecordId: pay.id,
    sourceRecordType: 'fee_payment',
    sourceReference: pay.receiptNumber,
    sourceDate: pay.paymentDate,
    sourceAmount: safeAmt,
    studentId: pay.studentId,
    financialAccountId: pay.financialAccountId,
    targetDebitAccountCode: debitCode,
    targetCreditAccountCode: '2100',
    classification: 'eligible_row_level_bridge',
    exclusionReason: null,
    sourceFingerprint: fingerprint,
    sourceSnapshot: baseSnapshot,
  });
}

export interface LegacyWaiverSource {
  id: string;
  invoiceId: string | null;
  studentId: string | null;
  waiverType: string | null;
  amount: string | null;
  reason: string | null;
  createdAt: string | null;
  parentInvoiceAccountingStatus: string | null;
  parentInvoiceJournalEntryId: string | null;
}

export function classifyLegacyWaiver(
  waiver: LegacyWaiverSource,
  ctx: CutoverContext,
): ClassifiedCutoverRow {
  const amtMinor = safeMinor(waiver.amount);
  const safeAmt = amtMinor !== null && amtMinor > 0n ? fromMinorUnits(amtMinor) : '0.00';
  const waiverDate = waiver.createdAt ? waiver.createdAt.slice(0, 10) : null;
  const fingerprint = computeCutoverSourceFingerprint({
    sourceRecordType: 'fee_waiver',
    sourceRecordId: waiver.id,
    sourceReference: waiver.invoiceId,
    sourceDate: waiverDate,
    amount: safeAmt,
    studentId: waiver.studentId,
  });
  const baseSnapshot = {
    waiverType: waiver.waiverType,
    amount: waiver.amount,
    parentInvoiceAccountingStatus: waiver.parentInvoiceAccountingStatus,
  };

  if (waiver.parentInvoiceAccountingStatus === 'gl_posted' || waiver.parentInvoiceJournalEntryId) {
    return finalizeRow({
      sourceRecordId: waiver.id,
      sourceRecordType: 'fee_waiver',
      sourceReference: waiver.invoiceId,
      sourceDate: waiverDate,
      sourceAmount: safeAmt,
      studentId: waiver.studentId,
      financialAccountId: null,
      targetDebitAccountCode: null,
      targetCreditAccountCode: null,
      classification: 'already_gl_posted',
      exclusionReason: 'Parent invoice is already GL-posted; waiver is excluded to prevent double posting.',
      sourceFingerprint: fingerprint,
      sourceSnapshot: baseSnapshot,
    });
  }

  if (
    ctx.existingMigratedSourceKeys.has(sourceKey('fee_waiver', waiver.id)) ||
    ctx.existingLegacyBridgeJournalIds.has(waiver.id.toLowerCase()) ||
    ctx.seenFingerprintsInBatch.has(fingerprint)
  ) {
    return finalizeRow({
      sourceRecordId: waiver.id,
      sourceRecordType: 'fee_waiver',
      sourceReference: waiver.invoiceId,
      sourceDate: waiverDate,
      sourceAmount: safeAmt,
      studentId: waiver.studentId,
      financialAccountId: null,
      targetDebitAccountCode: null,
      targetCreditAccountCode: null,
      classification: 'duplicate_source_record',
      exclusionReason: 'Duplicate waiver source record or fingerprint detected.',
      sourceFingerprint: fingerprint,
      sourceSnapshot: baseSnapshot,
    });
  }
  ctx.seenFingerprintsInBatch.add(fingerprint);

  if (!waiver.invoiceId || !waiver.studentId || amtMinor === null || amtMinor <= 0n || !waiverDate) {
    return finalizeRow({
      sourceRecordId: waiver.id,
      sourceRecordType: 'fee_waiver',
      sourceReference: waiver.invoiceId,
      sourceDate: waiverDate,
      sourceAmount: safeAmt,
      studentId: waiver.studentId,
      financialAccountId: null,
      targetDebitAccountCode: null,
      targetCreditAccountCode: null,
      classification: 'ineligible_missing_source_data',
      exclusionReason: 'Waiver is missing invoice link, student, valid date, or positive amount.',
      sourceFingerprint: fingerprint,
      sourceSnapshot: baseSnapshot,
    });
  }

  if (!ctx.hasOpenFiscalPeriodForDate(waiverDate)) {
    return finalizeRow({
      sourceRecordId: waiver.id,
      sourceRecordType: 'fee_waiver',
      sourceReference: waiver.invoiceId,
      sourceDate: waiverDate,
      sourceAmount: safeAmt,
      studentId: waiver.studentId,
      financialAccountId: null,
      targetDebitAccountCode: null,
      targetCreditAccountCode: null,
      classification: 'requires_manual_review',
      exclusionReason: 'Historical waiver falls outside an open fiscal period; net receivable balance must be reconciled manually.',
      sourceFingerprint: fingerprint,
      sourceSnapshot: baseSnapshot,
    });
  }

  return finalizeRow({
    sourceRecordId: waiver.id,
    sourceRecordType: 'fee_waiver',
    sourceReference: waiver.invoiceId,
    sourceDate: waiverDate,
    sourceAmount: safeAmt,
    studentId: waiver.studentId,
    financialAccountId: null,
    targetDebitAccountCode: '5900',
    targetCreditAccountCode: '1100',
    classification: 'eligible_row_level_bridge',
    exclusionReason: null,
    sourceFingerprint: fingerprint,
    sourceSnapshot: baseSnapshot,
  });
}

export interface CutoverReconciliationSummary {
  totalRows: number;
  eligibleRows: number;
  openingBalanceRows: number;
  alreadyPostedRows: number;
  ineligibleRows: number;
  duplicateRows: number;
  manualReviewRows: number;
  sourceTotalAmount: string;
  proposedDebitTotal: string;
  proposedCreditTotal: string;
  openingBalanceTotal: string;
  varianceAmount: string;
  isReconciled: boolean;
  blockers: string[];
}

/**
 * Computes exact BigInt cutover reconciliation totals across all classified rows.
 * Never reports isReconciled = true if debit !== credit, variance !== 0, or manual review items exist.
 */
export function summarizeCutoverPreviewAndReconciliation(
  rows: ReadonlyArray<ClassifiedCutoverRow>,
): CutoverReconciliationSummary {
  let eligibleRows = 0;
  let openingBalanceRows = 0;
  let alreadyPostedRows = 0;
  let ineligibleRows = 0;
  let duplicateRows = 0;
  let manualReviewRows = 0;

  let sourceTotalMinor = 0n;
  let proposedDebitMinor = 0n;
  let proposedCreditMinor = 0n;
  let openingBalanceMinor = 0n;

  for (const row of rows) {
    switch (row.classification) {
      case 'eligible_row_level_bridge':
        eligibleRows += 1;
        break;
      case 'opening_balance_required':
        openingBalanceRows += 1;
        break;
      case 'already_gl_posted':
        alreadyPostedRows += 1;
        break;
      case 'ineligible_missing_source_data':
        ineligibleRows += 1;
        break;
      case 'duplicate_source_record':
        duplicateRows += 1;
        break;
      case 'requires_manual_review':
        manualReviewRows += 1;
        break;
    }

    const rowSrc = safeMinor(row.sourceAmount) ?? 0n;
    const rowDr = safeMinor(row.proposedDebitAmount) ?? 0n;
    const rowCr = safeMinor(row.proposedCreditAmount) ?? 0n;

    if (
      row.classification === 'eligible_row_level_bridge' ||
      row.classification === 'opening_balance_required'
    ) {
      sourceTotalMinor += rowSrc;
    }
    proposedDebitMinor += rowDr;
    proposedCreditMinor += rowCr;
    if (row.classification === 'opening_balance_required' && rowDr > 0n) {
      openingBalanceMinor += rowDr;
    }
  }

  const drCrDiff = proposedDebitMinor - proposedCreditMinor;
  const sourceVsPostedDiff = sourceTotalMinor - proposedDebitMinor;
  const varianceMinor = drCrDiff !== 0n ? drCrDiff : sourceVsPostedDiff;

  const blockers: string[] = [];
  if (manualReviewRows > 0) {
    blockers.push(`${manualReviewRows} record(s) require manual accounting review before approval.`);
  }
  if (drCrDiff !== 0n) {
    blockers.push(`Proposed debits (${fromMinorUnits(proposedDebitMinor)}) do not equal proposed credits (${fromMinorUnits(proposedCreditMinor)}).`);
  }
  if (sourceVsPostedDiff !== 0n) {
    blockers.push(
      `Unexplained variance (${fromMinorUnits(sourceVsPostedDiff)}) between eligible/opening source total and proposed GL postings.`,
    );
  }
  if (eligibleRows === 0 && openingBalanceRows === 0) {
    blockers.push('Cutover batch contains no eligible row-level records or opening balance entries to process.');
  }

  return {
    totalRows: rows.length,
    eligibleRows,
    openingBalanceRows,
    alreadyPostedRows,
    ineligibleRows,
    duplicateRows,
    manualReviewRows,
    sourceTotalAmount: fromMinorUnits(sourceTotalMinor),
    proposedDebitTotal: fromMinorUnits(proposedDebitMinor),
    proposedCreditTotal: fromMinorUnits(proposedCreditMinor),
    openingBalanceTotal: fromMinorUnits(openingBalanceMinor),
    varianceAmount: fromMinorUnits(varianceMinor),
    isReconciled: blockers.length === 0,
    blockers,
  };
}

/**
 * Pure execution gate check ensuring zero cutover executes without approval,
 * maker/checker separation, and exact zero-variance reconciliation.
 */
export function validateCutoverExecutionGate(params: {
  status: string;
  approvalRequestId: string | null;
  requestedBy: string;
  approvedBy: string | null;
  isReconciled: boolean;
  varianceAmount: string;
  proposedDebitTotal: string;
  proposedCreditTotal: string;
  manualReviewRows: number;
  eligibleRows: number;
  openingBalanceRows: number;
}): void {
  if (params.status !== 'approved') {
    throw new AppError(
      409,
      'CUTOVER_NOT_APPROVED',
      `Cutover batch must be in 'approved' status before execution (current: '${params.status}').`,
    );
  }
  if (!params.approvalRequestId || !params.approvedBy) {
    throw new AppError(
      409,
      'CUTOVER_APPROVAL_MISSING',
      'Cutover batch lacks required maker/checker approval metadata.',
    );
  }
  if (params.approvedBy === params.requestedBy) {
    throw new AppError(
      403,
      'SELF_APPROVAL_FORBIDDEN',
      'Requester and approver must be two distinct authorized users.',
    );
  }
  if (!params.isReconciled || (safeMinor(params.varianceAmount) ?? 1n) !== 0n) {
    throw new AppError(
      409,
      'CUTOVER_UNRECONCILED_VARIANCE',
      'Cannot execute cutover with unexplained reconciliation variance.',
    );
  }
  if (
    (safeMinor(params.proposedDebitTotal) ?? -1n) !==
    (safeMinor(params.proposedCreditTotal) ?? -2n)
  ) {
    throw new AppError(
      409,
      'CUTOVER_UNBALANCED_JOURNALS',
      'Proposed debit and credit totals do not balance.',
    );
  }
  if (params.manualReviewRows > 0) {
    throw new AppError(
      409,
      'CUTOVER_MANUAL_REVIEW_PENDING',
      'Resolve all manual-review records before executing a cutover batch.',
    );
  }
  if (params.eligibleRows <= 0 && params.openingBalanceRows <= 0) {
    throw new AppError(
      409,
      'CUTOVER_EMPTY_SCOPE',
      'Cutover batch contains no eligible records or opening balances to post.',
    );
  }
}

// =============================================================================
// STAGE 6G PART 2 — GUARDED EXECUTION ENGINE PURE HELPERS
// =============================================================================

export const BACKUP_ATTESTATION_DECLARATION =
  'Operator declaration only: the authenticated operator states that a database backup exists and was independently verified outside this application. This record does NOT prove that the backup is valid, complete, or restorable.';

export const CUTOVER_CURRENCY_CODE = 'BDT' as const;

/**
 * Strict server-side feature flag check for LEGACY_FINANCE_CUTOVER_EXECUTION_ENABLED.
 * Disabled by default. Only exact lowercase 'true' (after optional whitespace trim) enables execution.
 */
export function isLegacyCutoverExecutionEnabled(rawValue: string | undefined): boolean {
  if (typeof rawValue !== 'string') return false;
  return rawValue.trim() === 'true';
}

export function sourceTableForRecordType(
  recordType: CutoverSourceRecordType,
): CutoverSourceTable {
  switch (recordType) {
    case 'student_fee_invoice':
      return 'student_fee_invoices';
    case 'fee_payment':
      return 'fee_payments';
    case 'fee_waiver':
      return 'fee_waivers';
    case 'payment_allocation':
      return 'payment_allocations';
    case 'student_credit_wallet':
      return 'student_credit_wallets';
    case 'finance_refund':
      return 'finance_refunds';
    case 'financial_account':
      return 'financial_accounts';
  }
}

/**
 * Computes a deterministic SHA-256 fingerprint binding a cutover batch's scope,
 * reconciliation totals, and classified source rows to its approval request.
 * Any change in source records, amounts, dates, or classifications alters this hash.
 */
export function computeBatchPreviewFingerprint(params: {
  cutoverType: CutoverType;
  sourceTable: CutoverSourceTable;
  targetAccountingScope: CutoverTargetScope;
  cutoverDate: string;
  academicYearId: string | null;
  sourcePeriodStart: string | null;
  sourcePeriodEnd: string | null;
  totalRows: number;
  eligibleRows: number;
  openingBalanceRows: number;
  alreadyPostedRows: number;
  ineligibleRows: number;
  duplicateRows: number;
  manualReviewRows: number;
  sourceTotalAmount: string;
  proposedDebitTotal: string;
  proposedCreditTotal: string;
  openingBalanceTotal: string;
  varianceAmount: string;
  rows: ReadonlyArray<{
    sourceRecordType: CutoverSourceRecordType;
    sourceRecordId: string;
    classification: CutoverClassification;
    sourceFingerprint: string;
  }>;
}): string {
  const sortedRows = [...params.rows]
    .map((r) => ({
      t: r.sourceRecordType,
      id: r.sourceRecordId.toLowerCase(),
      c: r.classification,
      f: r.sourceFingerprint.toLowerCase(),
    }))
    .sort((a, b) => {
      if (a.t !== b.t) return a.t.localeCompare(b.t);
      if (a.id !== b.id) return a.id.localeCompare(b.id);
      return a.f.localeCompare(b.f);
    });

  const canonical = JSON.stringify({
    v: 1,
    cutoverType: params.cutoverType,
    sourceTable: params.sourceTable,
    targetScope: params.targetAccountingScope,
    cutoverDate: params.cutoverDate.slice(0, 10),
    academicYearId: params.academicYearId ? params.academicYearId.toLowerCase() : null,
    sourcePeriodStart: params.sourcePeriodStart ? params.sourcePeriodStart.slice(0, 10) : null,
    sourcePeriodEnd: params.sourcePeriodEnd ? params.sourcePeriodEnd.slice(0, 10) : null,
    counts: [
      params.totalRows,
      params.eligibleRows,
      params.openingBalanceRows,
      params.alreadyPostedRows,
      params.ineligibleRows,
      params.duplicateRows,
      params.manualReviewRows,
    ],
    totals: [
      (safeMinor(params.sourceTotalAmount) ?? 0n).toString(),
      (safeMinor(params.proposedDebitTotal) ?? 0n).toString(),
      (safeMinor(params.proposedCreditTotal) ?? 0n).toString(),
      (safeMinor(params.openingBalanceTotal) ?? 0n).toString(),
      (safeMinor(params.varianceAmount) ?? 0n).toString(),
    ],
    rows: sortedRows,
  });

  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export interface GuardedCutoverExecutionPreconditions {
  featureFlagEnabled: boolean;
  infrastructureAvailable: boolean;
  batchStatus: string;
  targetAccountingScope: CutoverTargetScope;
  isReconciled: boolean;
  varianceAmount: string;
  proposedDebitTotal: string;
  proposedCreditTotal: string;
  ineligibleRows: number;
  manualReviewRows: number;
  eligibleRows: number;
  openingBalanceRows: number;
  approvalRequestId: string | null;
  approvalRequestType: string | null;
  approvalTargetId: string | null;
  batchId: string;
  approvalStatus: string | null;
  approvalConsumed: boolean;
  requestedBy: string;
  approvedBy: string | null;
  executedBy: string;
  hasValidBackupAttestation: boolean;
  approvedPreviewFingerprint: string | null;
  storedPreviewFingerprint: string | null;
  livePreviewFingerprint: string | null;
  hasCompletedExecution: boolean;
  hasRunningExecution: boolean;
}

export function collectCutoverExecutionBlockers(
  p: GuardedCutoverExecutionPreconditions,
): Array<{ code: string; message: string }> {
  const blockers: Array<{ code: string; message: string }> = [];

  if (!p.featureFlagEnabled) {
    blockers.push({
      code: 'CUTOVER_EXECUTION_DISABLED',
      message: 'Legacy financial cutover execution is disabled on the server.',
    });
  }
  if (!p.infrastructureAvailable) {
    blockers.push({
      code: 'DATABASE_UNAVAILABLE',
      message: 'Database infrastructure is not configured or unavailable.',
    });
  }
  if (p.targetAccountingScope === 'dry_run_only') {
    blockers.push({
      code: 'CUTOVER_DRY_RUN_ONLY',
      message: 'Dry-run preview batches cannot be executed into the General Ledger.',
    });
  }
  if (p.hasCompletedExecution) {
    blockers.push({
      code: 'CUTOVER_ALREADY_EXECUTED',
      message: 'This cutover batch has already been successfully executed.',
    });
  }
  if (p.hasRunningExecution) {
    blockers.push({
      code: 'CUTOVER_EXECUTION_IN_PROGRESS',
      message: 'Another execution attempt for this batch is currently running.',
    });
  }
  if (p.batchStatus !== 'approved') {
    blockers.push({
      code: 'CUTOVER_NOT_APPROVED',
      message: `Cutover batch must be in 'approved' status before execution (current: '${p.batchStatus}').`,
    });
  }
  if (!p.isReconciled || (safeMinor(p.varianceAmount) ?? 1n) !== 0n) {
    blockers.push({
      code: 'CUTOVER_UNRECONCILED_VARIANCE',
      message: 'Reconciliation variance must be exactly zero before execution.',
    });
  }
  if (
    (safeMinor(p.proposedDebitTotal) ?? -1n) !==
    (safeMinor(p.proposedCreditTotal) ?? -2n)
  ) {
    blockers.push({
      code: 'CUTOVER_UNBALANCED_JOURNALS',
      message: 'Proposed debit and credit totals do not balance.',
    });
  }
  if (p.ineligibleRows > 0) {
    blockers.push({
      code: 'CUTOVER_INELIGIBLE_RECORDS_PRESENT',
      message: `Execution is blocked while ${p.ineligibleRows} ineligible missing-data record(s) remain unresolved.`,
    });
  }
  if (p.manualReviewRows > 0) {
    blockers.push({
      code: 'CUTOVER_MANUAL_REVIEW_PENDING',
      message: `Execution is blocked while ${p.manualReviewRows} manual-review record(s) remain unresolved.`,
    });
  }
  if (p.eligibleRows <= 0 && p.openingBalanceRows <= 0) {
    blockers.push({
      code: 'CUTOVER_EMPTY_SCOPE',
      message: 'Cutover batch contains no eligible records or opening balance entries to execute.',
    });
  }
  if (
    !p.approvalRequestId ||
    p.approvalRequestType !== 'legacy_cutover' ||
    p.approvalTargetId !== p.batchId ||
    !p.approvedBy
  ) {
    blockers.push({
      code: 'CUTOVER_APPROVAL_MISSING',
      message: 'A valid independent legacy_cutover approval bound to this batch is required.',
    });
  } else {
    if (p.approvalStatus !== 'approved') {
      blockers.push({
        code: 'CUTOVER_APPROVAL_NOT_VALID',
        message: `Linked approval request is not in an executable 'approved' state (current: '${p.approvalStatus ?? 'missing'}').`,
      });
    }
    if (p.approvalConsumed) {
      blockers.push({
        code: 'CUTOVER_APPROVAL_ALREADY_CONSUMED',
        message: 'Linked approval request has already been consumed by a prior completed execution.',
      });
    }
    if (p.approvedBy === p.requestedBy) {
      blockers.push({
        code: 'SELF_APPROVAL_FORBIDDEN',
        message: 'Batch requester and approver must be two distinct authorized users.',
      });
    }
    if (p.executedBy === p.approvedBy) {
      blockers.push({
        code: 'EXECUTOR_EQUALS_APPROVER_FORBIDDEN',
        message: 'Executing operator must differ from the approving user (no administrator bypass).',
      });
    }
  }
  if (!p.hasValidBackupAttestation) {
    blockers.push({
      code: 'BACKUP_ATTESTATION_REQUIRED',
      message: 'A confirmed operator backup attestation is required before execution.',
    });
  }
  if (!p.approvedPreviewFingerprint) {
    blockers.push({
      code: 'APPROVED_FINGERPRINT_MISSING',
      message: 'Approval request is missing the bound preview fingerprint.',
    });
  } else {
    if (
      p.storedPreviewFingerprint &&
      p.approvedPreviewFingerprint !== p.storedPreviewFingerprint
    ) {
      blockers.push({
        code: 'STALE_PREVIEW_FINGERPRINT',
        message: 'Approved preview fingerprint does not match the batch preview fingerprint.',
      });
    }
    if (
      p.livePreviewFingerprint &&
      p.approvedPreviewFingerprint !== p.livePreviewFingerprint
    ) {
      blockers.push({
        code: 'SOURCE_RECORDS_CHANGED',
        message: 'Underlying legacy source records changed after approval; re-preview and re-approval are required.',
      });
    }
  }

  return blockers;
}

/**
 * Enforces all 13 Stage 6G Part 2 execution preconditions strictly on the server.
 * Throws AppError on the first blocking violation using an appropriate HTTP status.
 */
export function validateGuardedCutoverExecutionPreconditions(
  p: GuardedCutoverExecutionPreconditions,
): void {
  const blockers = collectCutoverExecutionBlockers(p);
  if (blockers.length === 0) return;
  const first = blockers[0]!;
  const statusCode =
    first.code === 'CUTOVER_EXECUTION_DISABLED' || first.code === 'DATABASE_UNAVAILABLE'
      ? 503
      : first.code === 'SELF_APPROVAL_FORBIDDEN' ||
          first.code === 'EXECUTOR_EQUALS_APPROVER_FORBIDDEN'
        ? 403
        : 409;
  throw new AppError(statusCode, first.code, first.message, {
    details: blockers.map((b) => ({ field: b.code, message: b.message })),
  });
}

export function evaluateCutoverExecutionAvailability(params: {
  featureFlagEnabled: boolean;
  infrastructureAvailable: boolean;
  hasExecutePermission: boolean;
  batchBlockers?: ReadonlyArray<{ code: string; message: string }>;
}): {
  executionEnabled: boolean;
  hasExecutePermission: boolean;
  infrastructureAvailable: boolean;
  canAttemptExecution: boolean;
  blockingConditions: Array<{ code: string; message: string }>;
} {
  const blockingConditions: Array<{ code: string; message: string }> = [];
  if (!params.featureFlagEnabled) {
    blockingConditions.push({
      code: 'CUTOVER_EXECUTION_DISABLED',
      message: 'Legacy financial cutover execution is disabled on the server.',
    });
  }
  if (!params.hasExecutePermission) {
    blockingConditions.push({
      code: 'MISSING_EXECUTE_PERMISSION',
      message: 'Your account does not hold the finance.cutover.execute permission.',
    });
  }
  if (!params.infrastructureAvailable) {
    blockingConditions.push({
      code: 'DATABASE_UNAVAILABLE',
      message: 'Database infrastructure is not configured or unavailable.',
    });
  }
  if (params.batchBlockers) {
    for (const b of params.batchBlockers) {
      if (!blockingConditions.some((existing) => existing.code === b.code)) {
        blockingConditions.push(b);
      }
    }
  }
  return {
    executionEnabled: params.featureFlagEnabled,
    hasExecutePermission: params.hasExecutePermission,
    infrastructureAvailable: params.infrastructureAvailable,
    canAttemptExecution:
      params.featureFlagEnabled &&
      params.hasExecutePermission &&
      params.infrastructureAvailable &&
      blockingConditions.length === 0,
    blockingConditions,
  };
}

/**
 * Pure double-entry line builder for Stage 6G Part 2 execution.
 * Enforces integer minor-unit balance, forbids recognizing liabilities (2200/2300/2100)
 * as revenue (4xxx), and rejects missing or non-positive amounts.
 */
export function buildBalancedCutoverJournalLines(params: {
  classification: CutoverClassification;
  sourceRecordType: CutoverSourceRecordType;
  debitAccountCode: string | null;
  creditAccountCode: string | null;
  debitLedgerAccountId: string | undefined;
  creditLedgerAccountId: string | undefined;
  amount: string;
  studentId: string | null;
  financialAccountId: string | null;
  memo: string;
}): {
  sourceType: 'legacy_bridge' | 'opening_balance';
  amountFormatted: string;
  amountMinor: bigint;
  lines: Array<{
    ledgerAccountId: string;
    debitAmount: string;
    creditAmount: string;
    studentId: string | null;
    financialAccountId: string | null;
    memo: string;
  }>;
} {
  if (
    params.classification !== 'eligible_row_level_bridge' &&
    params.classification !== 'opening_balance_required'
  ) {
    throw new AppError(
      409,
      'CUTOVER_NON_POSTABLE_CLASSIFICATION',
      `Classification '${params.classification}' cannot generate a journal entry.`,
    );
  }
  const amountMinor = safeMinor(params.amount);
  if (amountMinor === null || amountMinor <= 0n) {
    throw new AppError(
      409,
      'CUTOVER_INVALID_AMOUNT',
      'Cutover journal posting requires a strictly positive monetary amount.',
    );
  }
  if (
    !params.debitAccountCode ||
    !params.creditAccountCode ||
    !params.debitLedgerAccountId ||
    !params.creditLedgerAccountId
  ) {
    throw new AppError(
      409,
      'CUTOVER_LEDGER_MAPPING_MISSING',
      'Required debit or credit ledger account mapping is missing.',
    );
  }
  if (params.debitAccountCode === params.creditAccountCode) {
    throw new AppError(
      409,
      'CUTOVER_SELF_OFFSETTING_ENTRY',
      'Debit and credit accounts must be distinct.',
    );
  }

  // Strictly forbid recognizing unallocated receipts (2100), student wallet liabilities (2200),
  // or refund liabilities (2300) as revenue (4xxx).
  const isLiabilityCode = (code: string) =>
    code === '2100' || code === '2200' || code === '2300';
  const isRevenueCode = (code: string) => /^4\d{3}$/.test(code);
  if (
    (isLiabilityCode(params.debitAccountCode) && isRevenueCode(params.creditAccountCode)) ||
    (isLiabilityCode(params.creditAccountCode) && isRevenueCode(params.debitAccountCode))
  ) {
    throw new AppError(
      409,
      'CUTOVER_LIABILITY_AS_REVENUE_FORBIDDEN',
      'Liability balances (unallocated receipts, student wallets, or refunds payable) cannot be recognized as revenue.',
    );
  }

  // Never post physical cash/bank/MFS (1000/1010/1020) without a verified financial_account_id
  // for eligible_row_level_bridge payments.
  const isPhysicalAssetCode = (code: string) =>
    code === '1000' || code === '1010' || code === '1020';
  if (
    params.sourceRecordType === 'fee_payment' &&
    params.classification === 'eligible_row_level_bridge' &&
    isPhysicalAssetCode(params.debitAccountCode) &&
    !params.financialAccountId
  ) {
    throw new AppError(
      409,
      'CUTOVER_MISSING_FINANCIAL_ACCOUNT',
      'Row-level payment bridge cannot debit cash, bank, or MFS without a linked financial account.',
    );
  }

  const amountFormatted = fromMinorUnits(amountMinor);
  const attachFinAcc =
    params.classification === 'eligible_row_level_bridge' &&
    isPhysicalAssetCode(params.debitAccountCode)
      ? params.financialAccountId
      : null;

  return {
    sourceType:
      params.classification === 'opening_balance_required' ? 'opening_balance' : 'legacy_bridge',
    amountFormatted,
    amountMinor,
    lines: [
      {
        ledgerAccountId: params.debitLedgerAccountId,
        debitAmount: amountFormatted,
        creditAmount: '0.00',
        studentId: params.studentId,
        financialAccountId: attachFinAcc,
        memo: params.memo,
      },
      {
        ledgerAccountId: params.creditLedgerAccountId,
        debitAmount: '0.00',
        creditAmount: amountFormatted,
        studentId: params.studentId,
        financialAccountId: null,
        memo: params.memo,
      },
    ],
  };
}

/**
 * Sanitizes errors from cutover execution so SQL text, stack traces,
 * constraint internals, and student PII are never exposed to API callers.
 */
export function sanitizeCutoverExecutionError(err: unknown): {
  code: string;
  message: string;
} {
  if (err instanceof AppError) {
    return {
      code: err.code,
      message: err.message.slice(0, 400),
    };
  }
  const pgCode =
    err && typeof err === 'object' && 'code' in err && typeof (err as { code: unknown }).code === 'string'
      ? (err as { code: string }).code
      : '';
  if (pgCode === '23505') {
    return {
      code: 'CUTOVER_DUPLICATE_CONFLICT',
      message: 'Cutover execution was rolled back because a duplicate posting or execution conflict occurred.',
    };
  }
  if (pgCode === '23514' || pgCode === '55000') {
    return {
      code: 'CUTOVER_INTEGRITY_CONSTRAINT',
      message: 'Cutover execution was rolled back because an accounting integrity rule rejected the operation.',
    };
  }
  if (pgCode === '40001' || pgCode === '40P01' || pgCode === '55P03') {
    return {
      code: 'CUTOVER_CONCURRENCY_CONFLICT',
      message: 'Cutover execution was rolled back due to a concurrent update. Retry safely with the same idempotency key.',
    };
  }
  return {
    code: 'CUTOVER_EXECUTION_FAILED',
    message: 'Cutover execution failed and all financial writes were rolled back. Contact an administrator to review audit logs.',
  };
}

