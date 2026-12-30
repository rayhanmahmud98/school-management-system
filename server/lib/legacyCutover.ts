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
