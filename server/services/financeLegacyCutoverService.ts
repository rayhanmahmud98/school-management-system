import type { PoolClient } from 'pg';
import type {
  CancelCutoverBatchInput,
  CutoverBatchStatus,
  CutoverClassification,
  CutoverEligibilityStatus,
  CutoverRowProcessingStatus,
  CutoverSourceRecordType,
  CutoverSourceTable,
  CutoverTargetScope,
  CutoverType,
  ListCutoverBatchesQuery,
  ListCutoverRowsQuery,
  OpeningBalanceCategory,
  OpeningBalanceStatus,
  PreviewLegacyCutoverInput,
  SubmitCutoverApprovalInput,
} from '../../shared/schemas/finance.ts';
import { query, withTransaction } from '../db/pool.ts';
import { AppError } from '../lib/errors.ts';
import {
  classifyLegacyInvoice,
  classifyLegacyPayment,
  classifyLegacyWaiver,
  computeBatchPreviewFingerprint,
  formatCutoverBatchNumber,
  hasStage6gCutoverPermission,
  resolveCutoverScope,
  summarizeCutoverPreviewAndReconciliation,
  validateCutoverExecutionGate,
  type ClassifiedCutoverRow,
  type CutoverContext,
  type Stage6gCutoverPermission,
} from '../lib/legacyCutover.ts';
import { fromMinorUnits, toMinorUnits } from '../lib/money.ts';
import {
  createApprovalRequestTx,
  type ActorAuthContext,
} from '../repositories/accountingRepository.ts';
import type { FinanceMeta } from '../repositories/financeRepository.ts';
import { writeAuditLog } from '../repositories/userRepository.ts';

function assertCutoverPermission(actor: ActorAuthContext, required: Stage6gCutoverPermission): void {
  if (actor.role === 'student' || actor.role === 'parent') {
    throw new AppError(
      403,
      'FORBIDDEN',
      'Students and parents cannot access legacy financial cutover operations.',
    );
  }
  if (!hasStage6gCutoverPermission(actor.role, actor.permissions, required)) {
    throw new AppError(403, 'FORBIDDEN', `Missing required permission: ${required}.`);
  }
}

function dateStr(v: Date | string | null | undefined): string | null {
  if (!v) return null;
  return v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);
}

function isoTs(v: Date | string | null | undefined): string | null {
  if (!v) return null;
  return v instanceof Date ? v.toISOString() : String(v);
}

async function nextCutoverSequence(client: PoolClient, isoDate: string): Promise<string> {
  const year = /^\d{4}/.test(isoDate) ? isoDate.slice(0, 4) : String(new Date().getUTCFullYear());
  const key = `CUT:${year}`;
  await client.query(
    `INSERT INTO finance_sequences (seq_key, last_value) VALUES ($1, 0) ON CONFLICT (seq_key) DO NOTHING`,
    [key],
  );
  const res = await client.query<{ last_value: string }>(
    `UPDATE finance_sequences SET last_value = last_value + 1 WHERE seq_key = $1 RETURNING last_value`,
    [key],
  );
  return formatCutoverBatchNumber(year, Number(res.rows[0]!.last_value));
}

interface CutoverBatchDb {
  id: string;
  batch_number: string;
  cutover_type: CutoverType;
  source_module: string;
  source_table: CutoverSourceTable;
  target_accounting_scope: CutoverTargetScope;
  cutover_date: Date | string;
  fiscal_period_id: string | null;
  academic_year_id: string | null;
  source_period_start: Date | string | null;
  source_period_end: Date | string | null;
  status: CutoverBatchStatus;
  total_rows: number;
  eligible_rows: number;
  opening_balance_rows: number;
  already_posted_rows: number;
  ineligible_rows: number;
  duplicate_rows: number;
  manual_review_rows: number;
  migrated_rows: number;
  skipped_rows: number;
  failed_rows: number;
  source_total_amount: string;
  proposed_debit_total: string;
  proposed_credit_total: string;
  opening_balance_total: string;
  variance_amount: string;
  is_reconciled: boolean;
  reconciliation_summary: Record<string, unknown> | null;
  approval_request_id: string | null;
  failure_reason: string | null;
  requested_by: string;
  requested_by_name?: string | null;
  approved_by: string | null;
  approved_by_name?: string | null;
  executed_by: string | null;
  previewed_at: Date | string;
  approved_at: Date | string | null;
  executed_at: Date | string | null;
  completed_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

interface CutoverRowDb {
  id: string;
  batch_id: string;
  source_record_id: string;
  source_record_type: CutoverSourceRecordType;
  source_reference: string | null;
  source_date: Date | string | null;
  source_amount: string;
  student_id: string | null;
  financial_account_id: string | null;
  target_debit_account_code: string | null;
  target_credit_account_code: string | null;
  target_journal_entry_id: string | null;
  classification: CutoverClassification;
  eligibility_status: CutoverEligibilityStatus;
  exclusion_reason: string | null;
  source_fingerprint: string;
  source_snapshot: Record<string, unknown> | null;
  processing_status: CutoverRowProcessingStatus;
  error_details: string | null;
  processed_at: Date | string | null;
  created_at: Date | string;
}

interface OpeningBalanceDb {
  id: string;
  reference_number: string;
  batch_id: string;
  ledger_account_id: string;
  ledger_account_code?: string | null;
  ledger_account_name?: string | null;
  financial_account_id: string | null;
  financial_account_code?: string | null;
  financial_account_name?: string | null;
  balance_category: OpeningBalanceCategory;
  opening_amount: string;
  direction: 'debit' | 'credit';
  cutover_date: Date | string;
  fiscal_period_id: string;
  source_evidence: string;
  reconciliation_reference: string;
  status: OpeningBalanceStatus;
  approval_request_id: string | null;
  journal_entry_id: string | null;
  requested_by: string;
  approved_by: string | null;
  approved_at: Date | string | null;
  posted_at: Date | string | null;
  created_at: Date | string;
}

function mapBatchDto(r: CutoverBatchDb) {
  return {
    id: r.id,
    batchNumber: r.batch_number,
    cutoverType: r.cutover_type,
    sourceModule: r.source_module,
    sourceTable: r.source_table,
    targetAccountingScope: r.target_accounting_scope,
    cutoverDate: dateStr(r.cutover_date),
    fiscalPeriodId: r.fiscal_period_id,
    academicYearId: r.academic_year_id,
    sourcePeriodStart: dateStr(r.source_period_start),
    sourcePeriodEnd: dateStr(r.source_period_end),
    status: r.status,
    counts: {
      totalRows: Number(r.total_rows),
      eligibleRows: Number(r.eligible_rows),
      openingBalanceRows: Number(r.opening_balance_rows),
      alreadyPostedRows: Number(r.already_posted_rows),
      ineligibleRows: Number(r.ineligible_rows),
      duplicateRows: Number(r.duplicate_rows),
      manualReviewRows: Number(r.manual_review_rows),
      migratedRows: Number(r.migrated_rows),
      skippedRows: Number(r.skipped_rows),
      failedRows: Number(r.failed_rows),
    },
    reconciliation: {
      sourceTotalAmount: fromMinorUnits(toMinorUnits(r.source_total_amount ?? '0')),
      proposedDebitTotal: fromMinorUnits(toMinorUnits(r.proposed_debit_total ?? '0')),
      proposedCreditTotal: fromMinorUnits(toMinorUnits(r.proposed_credit_total ?? '0')),
      openingBalanceTotal: fromMinorUnits(toMinorUnits(r.opening_balance_total ?? '0')),
      varianceAmount: fromMinorUnits(toMinorUnits(r.variance_amount ?? '0')),
      isReconciled: Boolean(r.is_reconciled),
      summary: r.reconciliation_summary ?? {},
    },
    approvalRequestId: r.approval_request_id,
    failureReason: r.failure_reason,
    requestedBy: r.requested_by,
    requestedByName: r.requested_by_name ?? null,
    approvedBy: r.approved_by,
    approvedByName: r.approved_by_name ?? null,
    executedBy: r.executed_by,
    previewedAt: isoTs(r.previewed_at),
    approvedAt: isoTs(r.approved_at),
    executedAt: isoTs(r.executed_at),
    completedAt: isoTs(r.completed_at),
    createdAt: isoTs(r.created_at),
    updatedAt: isoTs(r.updated_at),
  };
}

function mapRowDto(r: CutoverRowDb) {
  return {
    id: r.id,
    batchId: r.batch_id,
    sourceRecordId: r.source_record_id,
    sourceRecordType: r.source_record_type,
    sourceReference: r.source_reference,
    sourceDate: dateStr(r.source_date),
    sourceAmount: fromMinorUnits(toMinorUnits(r.source_amount ?? '0')),
    studentId: r.student_id,
    financialAccountId: r.financial_account_id,
    targetDebitAccountCode: r.target_debit_account_code,
    targetCreditAccountCode: r.target_credit_account_code,
    targetJournalEntryId: r.target_journal_entry_id,
    classification: r.classification,
    eligibilityStatus: r.eligibility_status,
    exclusionReason: r.exclusion_reason,
    sourceFingerprint: r.source_fingerprint,
    sourceSnapshot: r.source_snapshot ?? {},
    processingStatus: r.processing_status,
    errorDetails: r.error_details,
    processedAt: isoTs(r.processed_at),
    createdAt: isoTs(r.created_at),
  };
}

function mapOpeningBalanceDto(r: OpeningBalanceDb) {
  return {
    id: r.id,
    referenceNumber: r.reference_number,
    batchId: r.batch_id,
    ledgerAccountId: r.ledger_account_id,
    ledgerAccountCode: r.ledger_account_code ?? null,
    ledgerAccountName: r.ledger_account_name ?? null,
    financialAccountId: r.financial_account_id,
    financialAccountCode: r.financial_account_code ?? null,
    financialAccountName: r.financial_account_name ?? null,
    balanceCategory: r.balance_category,
    openingAmount: fromMinorUnits(toMinorUnits(r.opening_amount ?? '0')),
    direction: r.direction,
    cutoverDate: dateStr(r.cutover_date),
    fiscalPeriodId: r.fiscal_period_id,
    sourceEvidence: r.source_evidence,
    reconciliationReference: r.reconciliation_reference,
    status: r.status,
    approvalRequestId: r.approval_request_id,
    journalEntryId: r.journal_entry_id,
    requestedBy: r.requested_by,
    approvedBy: r.approved_by,
    approvedAt: isoTs(r.approved_at),
    postedAt: isoTs(r.posted_at),
    createdAt: isoTs(r.created_at),
  };
}

/**
 * Shared read-only scanner & deterministic classifier reused by preview, approval,
 * and Stage 6G Part 2 guarded execution to verify live source records have not drifted.
 */
export async function scanAndClassifyCutoverScopeTx(
  client: PoolClient,
  scope: {
    cutoverType: CutoverType;
    sourceTable: CutoverSourceTable;
    targetAccountingScope: CutoverTargetScope;
    cutoverDate: string;
    academicYearId: string | null;
    sourcePeriodStart: string | null;
    sourcePeriodEnd: string | null;
  },
) {
    // Load open fiscal period ranges for deterministic period classification.
    const periodsRes = await client.query<{ id: string; start_date: Date | string; end_date: Date | string; status: string }>(
      `SELECT id, start_date, end_date, status FROM fiscal_periods`,
    );
    const periods = periodsRes.rows.map((p) => ({
      id: p.id,
      start: dateStr(p.start_date)!,
      end: dateStr(p.end_date)!,
      status: p.status,
    }));
    const cutoverPeriod = periods.find(
      (p) => scope.cutoverDate >= p.start && scope.cutoverDate <= p.end,
    );

    // Load already-migrated records and existing legacy_bridge journals to guarantee zero double-counting.
    const migratedRes = await client.query<{ source_record_type: string; source_record_id: string }>(
      `SELECT source_record_type, source_record_id
       FROM legacy_cutover_rows
       WHERE processing_status = 'migrated'`,
    );
    const bridgeJeRes = await client.query<{ source_type: string; source_id: string }>(
      `SELECT source_type, source_id FROM journal_entries WHERE source_type = 'legacy_bridge'`,
    );

    const existingMigratedSourceKeys = new Set(
      migratedRes.rows.map((r) => `${r.source_record_type}:${r.source_record_id.toLowerCase()}`),
    );
    const existingLegacyBridgeJournalIds = new Set(
      bridgeJeRes.rows.map((r) => r.source_id.toLowerCase()),
    );

    const finAccRes = await client.query<{ id: string; account_type: string }>(
      `SELECT id, account_type FROM financial_accounts`,
    );
    const financialAccountControlCodeById = new Map<string, string>();
    for (const acc of finAccRes.rows) {
      const code = acc.account_type === 'cash' ? '1000' : acc.account_type === 'mfs' ? '1020' : '1010';
      financialAccountControlCodeById.set(acc.id, code);
    }

    const ctx: CutoverContext = {
      cutoverDate: scope.cutoverDate,
      hasOpenFiscalPeriodForDate: (isoDate: string) =>
        periods.some((p) => p.status === 'open' && isoDate >= p.start && isoDate <= p.end),
      existingMigratedSourceKeys,
      existingLegacyBridgeJournalIds,
      seenReferencesInBatch: new Set<string>(),
      seenFingerprintsInBatch: new Set<string>(),
      financialAccountControlCodeById,
    };

    const classified: ClassifiedCutoverRow[] = [];

    const inspectInvoices =
      scope.cutoverType === 'comprehensive_dry_run' ||
      scope.cutoverType === 'invoices_row_bridge' ||
      scope.cutoverType === 'opening_balance_receivables';

    const inspectPayments =
      scope.cutoverType === 'comprehensive_dry_run' ||
      scope.cutoverType === 'payments_row_bridge' ||
      scope.cutoverType === 'opening_balance_unallocated';

    const inspectWaivers =
      scope.cutoverType === 'comprehensive_dry_run' ||
      scope.cutoverType === 'waivers_row_bridge';

    if (inspectInvoices) {
      const conds: string[] = [];
      const params: unknown[] = [];
      if (scope.academicYearId) {
        params.push(scope.academicYearId);
        conds.push(`i.academic_year_id = $${params.length}`);
      }
      if (scope.sourcePeriodStart) {
        params.push(scope.sourcePeriodStart);
        conds.push(`i.issue_date >= $${params.length}::date`);
      }
      if (scope.sourcePeriodEnd) {
        params.push(scope.sourcePeriodEnd);
        conds.push(`i.issue_date <= $${params.length}::date`);
      }
      const whereSql = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
      const invRes = await client.query<{
        id: string;
        invoice_number: string;
        student_id: string | null;
        academic_year_id: string | null;
        issue_date: Date | string | null;
        status: string;
        subtotal_amount: string | null;
        discount_amount: string | null;
        net_amount: string | null;
        paid_amount: string | null;
        balance_amount: string | null;
        accounting_status: string | null;
        recognition_journal_entry_id: string | null;
        items_sum: string | null;
        item_count: string;
        all_mapped: boolean;
      }>(
        `SELECT i.id, i.invoice_number, i.student_id, i.academic_year_id, i.issue_date, i.status,
                i.subtotal_amount::text, i.discount_amount::text, i.net_amount::text,
                i.paid_amount::text, i.balance_amount::text,
                i.accounting_status, i.recognition_journal_entry_id,
                COALESCE(SUM(ii.amount), 0)::text AS items_sum,
                COUNT(ii.id)::text AS item_count,
                COALESCE(BOOL_AND(fc.ledger_account_id IS NOT NULL), FALSE) AS all_mapped
         FROM student_fee_invoices i
         LEFT JOIN student_fee_invoice_items ii ON ii.invoice_id = i.id
         LEFT JOIN fee_categories fc ON fc.id = ii.category_id
         ${whereSql}
         GROUP BY i.id
         ORDER BY i.issue_date ASC, i.created_at ASC`,
        params,
      );
      for (const r of invRes.rows) {
        classified.push(
          classifyLegacyInvoice(
            {
              id: r.id,
              invoiceNumber: r.invoice_number,
              studentId: r.student_id,
              academicYearId: r.academic_year_id,
              issueDate: dateStr(r.issue_date),
              status: r.status,
              subtotalAmount: r.subtotal_amount,
              discountAmount: r.discount_amount,
              netAmount: r.net_amount,
              paidAmount: r.paid_amount,
              balanceAmount: r.balance_amount,
              accountingStatus: r.accounting_status,
              recognitionJournalEntryId: r.recognition_journal_entry_id,
              itemsSumAmount: r.items_sum,
              itemCount: Number(r.item_count),
              allCategoriesMappedToRevenueAccount: Boolean(r.all_mapped),
            },
            ctx,
          ),
        );
      }
    }

    if (inspectPayments) {
      const conds: string[] = [];
      const params: unknown[] = [];
      if (scope.sourcePeriodStart) {
        params.push(scope.sourcePeriodStart);
        conds.push(`p.payment_date >= $${params.length}::date`);
      }
      if (scope.sourcePeriodEnd) {
        params.push(scope.sourcePeriodEnd);
        conds.push(`p.payment_date <= $${params.length}::date`);
      }
      const whereSql = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
      const payRes = await client.query<{
        id: string;
        receipt_number: string | null;
        student_id: string | null;
        invoice_id: string | null;
        financial_account_id: string | null;
        amount: string | null;
        unallocated_amount: string | null;
        payment_method: string | null;
        payment_date: Date | string | null;
        status: string;
        accounting_status: string | null;
        journal_entry_id: string | null;
      }>(
        `SELECT p.id, p.receipt_number, p.student_id, p.invoice_id, p.financial_account_id,
                p.amount::text, p.unallocated_amount::text, p.payment_method,
                p.payment_date, p.status, p.accounting_status, p.journal_entry_id
         FROM fee_payments p
         ${whereSql}
         ORDER BY p.payment_date ASC, p.created_at ASC`,
        params,
      );
      for (const r of payRes.rows) {
        classified.push(
          classifyLegacyPayment(
            {
              id: r.id,
              receiptNumber: r.receipt_number,
              studentId: r.student_id,
              invoiceId: r.invoice_id,
              financialAccountId: r.financial_account_id,
              amount: r.amount,
              unallocatedAmount: r.unallocated_amount,
              paymentMethod: r.payment_method,
              paymentDate: dateStr(r.payment_date),
              status: r.status,
              accountingStatus: r.accounting_status,
              journalEntryId: r.journal_entry_id,
            },
            ctx,
          ),
        );
      }
    }

    if (inspectWaivers) {
      const conds: string[] = [];
      const params: unknown[] = [];
      if (scope.sourcePeriodStart) {
        params.push(scope.sourcePeriodStart);
        conds.push(`w.created_at::date >= $${params.length}::date`);
      }
      if (scope.sourcePeriodEnd) {
        params.push(scope.sourcePeriodEnd);
        conds.push(`w.created_at::date <= $${params.length}::date`);
      }
      const whereSql = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
      const wavRes = await client.query<{
        id: string;
        invoice_id: string | null;
        student_id: string | null;
        waiver_type: string | null;
        amount: string | null;
        reason: string | null;
        created_at: Date | string | null;
        parent_status: string | null;
        parent_je_id: string | null;
      }>(
        `SELECT w.id, w.invoice_id, w.student_id, w.waiver_type, w.amount::text, w.reason,
                w.created_at, i.accounting_status AS parent_status,
                i.recognition_journal_entry_id AS parent_je_id
         FROM fee_waivers w
         LEFT JOIN student_fee_invoices i ON i.id = w.invoice_id
         ${whereSql}
         ORDER BY w.created_at ASC`,
        params,
      );
      for (const r of wavRes.rows) {
        classified.push(
          classifyLegacyWaiver(
            {
              id: r.id,
              invoiceId: r.invoice_id,
              studentId: r.student_id,
              waiverType: r.waiver_type,
              amount: r.amount,
              reason: r.reason,
              createdAt: isoTs(r.created_at),
              parentInvoiceAccountingStatus: r.parent_status,
              parentInvoiceJournalEntryId: r.parent_je_id,
            },
            ctx,
          ),
        );
      }
    }

    const summary = summarizeCutoverPreviewAndReconciliation(classified);
    const previewFingerprint = computeBatchPreviewFingerprint({
      cutoverType: scope.cutoverType,
      sourceTable: scope.sourceTable,
      targetAccountingScope: scope.targetAccountingScope,
      cutoverDate: scope.cutoverDate,
      academicYearId: scope.academicYearId,
      sourcePeriodStart: scope.sourcePeriodStart,
      sourcePeriodEnd: scope.sourcePeriodEnd,
      totalRows: summary.totalRows,
      eligibleRows: summary.eligibleRows,
      openingBalanceRows: summary.openingBalanceRows,
      alreadyPostedRows: summary.alreadyPostedRows,
      ineligibleRows: summary.ineligibleRows,
      duplicateRows: summary.duplicateRows,
      manualReviewRows: summary.manualReviewRows,
      sourceTotalAmount: summary.sourceTotalAmount,
      proposedDebitTotal: summary.proposedDebitTotal,
      proposedCreditTotal: summary.proposedCreditTotal,
      openingBalanceTotal: summary.openingBalanceTotal,
      varianceAmount: summary.varianceAmount,
      rows: classified.map((row) => ({
        sourceRecordType: row.sourceRecordType,
        sourceRecordId: row.sourceRecordId,
        classification: row.classification,
        sourceFingerprint: row.sourceFingerprint,
      })),
    });

    return {
      cutoverPeriod,
      classified,
      summary,
      previewFingerprint,
    };
}

/**
 * Strictly read-only dry-run inspection of legacy source tables.
 * NEVER modifies invoices, payments, waivers, allocations, wallets, refunds, or GL entries.
 */
export async function previewLegacyCutover(
  input: PreviewLegacyCutoverInput,
  actor: ActorAuthContext,
  meta: FinanceMeta,
) {
  assertCutoverPermission(actor, 'finance.cutover.manage');
  const { sourceTable, targetAccountingScope } = resolveCutoverScope(input.cutoverType);

  return withTransaction(async (client) => {
    // Serialize duplicate dry-run preview creation for same scope/date.
    await client.query(
      `SELECT pg_advisory_xact_lock(hashtext($1))`,
      [`cutover_preview:${input.cutoverType}:${sourceTable}:${input.cutoverDate}`],
    );

    if (input.idempotencyKey) {
      const existing = await client.query<CutoverBatchDb>(
        `SELECT * FROM legacy_cutover_batches WHERE idempotency_key = $1`,
        [input.idempotencyKey],
      );
      if (existing.rows[0]) {
        const rowsRes = await client.query<CutoverRowDb>(
          `SELECT * FROM legacy_cutover_rows WHERE batch_id = $1 ORDER BY created_at ASC, id ASC LIMIT 200`,
          [existing.rows[0].id],
        );
        return {
          batch: mapBatchDto(existing.rows[0]),
          rows: rowsRes.rows.map(mapRowDto),
          alreadyExisted: true,
        };
      }
    }

    const { cutoverPeriod, classified, summary, previewFingerprint } =
      await scanAndClassifyCutoverScopeTx(client, {
        cutoverType: input.cutoverType,
        sourceTable,
        targetAccountingScope,
        cutoverDate: input.cutoverDate,
        academicYearId: input.academicYearId ?? null,
        sourcePeriodStart: input.sourcePeriodStart ?? null,
        sourcePeriodEnd: input.sourcePeriodEnd ?? null,
      });
    const batchNumber = await nextCutoverSequence(client, input.cutoverDate);

    const insBatch = await client.query<CutoverBatchDb>(
      `INSERT INTO legacy_cutover_batches (
         batch_number, cutover_type, source_module, source_table, target_accounting_scope,
         cutover_date, fiscal_period_id, academic_year_id, source_period_start, source_period_end,
         status, total_rows, eligible_rows, opening_balance_rows, already_posted_rows,
         ineligible_rows, duplicate_rows, manual_review_rows,
         source_total_amount, proposed_debit_total, proposed_credit_total, opening_balance_total,
         variance_amount, is_reconciled, reconciliation_summary, idempotency_key, requested_by
       ) VALUES (
         $1, $2, 'fees_finance', $3, $4,
         $5::date, $6, $7, $8::date, $9::date,
         'previewed', $10, $11, $12, $13,
         $14, $15, $16,
         $17::numeric, $18::numeric, $19::numeric, $20::numeric,
         $21::numeric, $22, $23::jsonb, $24, $25
       )
       RETURNING *`,
      [
        batchNumber,
        input.cutoverType,
        sourceTable,
        targetAccountingScope,
        input.cutoverDate,
        cutoverPeriod?.id ?? null,
        input.academicYearId ?? null,
        input.sourcePeriodStart ?? null,
        input.sourcePeriodEnd ?? null,
        summary.totalRows,
        summary.eligibleRows,
        summary.openingBalanceRows,
        summary.alreadyPostedRows,
        summary.ineligibleRows,
        summary.duplicateRows,
        summary.manualReviewRows,
        summary.sourceTotalAmount,
        summary.proposedDebitTotal,
        summary.proposedCreditTotal,
        summary.openingBalanceTotal,
        summary.varianceAmount,
        summary.isReconciled,
        JSON.stringify({
          blockers: summary.blockers,
          previewFingerprint,
          foundationOnlyDryRun: targetAccountingScope === 'dry_run_only',
        }),
        input.idempotencyKey ?? null,
        meta.actorUserId,
      ],
    );
    const batch = insBatch.rows[0]!;

    const persistedRows: CutoverRowDb[] = [];
    for (const row of classified) {
      const insRow = await client.query<CutoverRowDb>(
        `INSERT INTO legacy_cutover_rows (
           batch_id, source_record_id, source_record_type, source_reference, source_date,
           source_amount, student_id, financial_account_id,
           target_debit_account_code, target_credit_account_code,
           classification, eligibility_status, exclusion_reason, source_fingerprint, source_snapshot
         ) VALUES (
           $1, $2, $3, $4, $5::date,
           $6::numeric, $7, $8,
           $9, $10,
           $11, $12, $13, $14, $15::jsonb
         )
         RETURNING *`,
        [
          batch.id,
          row.sourceRecordId,
          row.sourceRecordType,
          row.sourceReference,
          row.sourceDate,
          row.sourceAmount,
          row.studentId,
          row.financialAccountId,
          row.targetDebitAccountCode,
          row.targetCreditAccountCode,
          row.classification,
          row.eligibilityStatus,
          row.exclusionReason,
          row.sourceFingerprint,
          JSON.stringify(row.sourceSnapshot),
        ],
      );
      if (persistedRows.length < 200) {
        persistedRows.push(insRow.rows[0]!);
      }
    }

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'legacy_cutover_previewed',
      targetType: 'legacy_cutover_batch',
      targetId: batch.id,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: {
        batchNumber,
        cutoverType: input.cutoverType,
        cutoverDate: input.cutoverDate,
        totalRows: summary.totalRows,
        eligibleRows: summary.eligibleRows,
        openingBalanceRows: summary.openingBalanceRows,
        isReconciled: summary.isReconciled,
        varianceAmount: summary.varianceAmount,
        previewFingerprint,
      },
    });

    return {
      batch: mapBatchDto(batch),
      rows: persistedRows.map(mapRowDto),
      alreadyExisted: false,
    };
  });
}

export async function listCutoverBatches(
  filters: ListCutoverBatchesQuery,
  actor: ActorAuthContext,
) {
  assertCutoverPermission(actor, 'finance.cutover.read');
  const conds: string[] = [];
  const params: unknown[] = [];
  if (filters.cutoverType) {
    params.push(filters.cutoverType);
    conds.push(`b.cutover_type = $${params.length}`);
  }
  if (filters.status) {
    params.push(filters.status);
    conds.push(`b.status = $${params.length}`);
  }
  if (filters.from) {
    params.push(filters.from);
    conds.push(`b.cutover_date >= $${params.length}::date`);
  }
  if (filters.to) {
    params.push(filters.to);
    conds.push(`b.cutover_date <= $${params.length}::date`);
  }
  const whereSql = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
  const countRes = await query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM legacy_cutover_batches b ${whereSql}`,
    params,
  );
  const total = Number(countRes.rows[0]?.count ?? 0);
  const offset = (filters.page - 1) * filters.pageSize;
  const pageRes = await query<CutoverBatchDb>(
    `SELECT b.*, u1.full_name AS requested_by_name, u2.full_name AS approved_by_name
     FROM legacy_cutover_batches b
     LEFT JOIN users u1 ON u1.id = b.requested_by
     LEFT JOIN users u2 ON u2.id = b.approved_by
     ${whereSql}
     ORDER BY b.created_at DESC
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, filters.pageSize, offset],
  );
  return {
    items: pageRes.rows.map(mapBatchDto),
    pagination: {
      page: filters.page,
      pageSize: filters.pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / filters.pageSize)),
    },
  };
}

export async function getCutoverBatchDetail(batchId: string, actor: ActorAuthContext) {
  assertCutoverPermission(actor, 'finance.cutover.read');
  const res = await query<CutoverBatchDb>(
    `SELECT b.*, u1.full_name AS requested_by_name, u2.full_name AS approved_by_name
     FROM legacy_cutover_batches b
     LEFT JOIN users u1 ON u1.id = b.requested_by
     LEFT JOIN users u2 ON u2.id = b.approved_by
     WHERE b.id = $1`,
    [batchId],
  );
  const batch = res.rows[0];
  if (!batch) {
    throw new AppError(404, 'CUTOVER_BATCH_NOT_FOUND', 'Legacy cutover batch not found.');
  }
  const obRes = await query<OpeningBalanceDb>(
    `SELECT ob.*, la.code AS ledger_account_code, la.name AS ledger_account_name,
            fa.code AS financial_account_code, fa.name AS financial_account_name
     FROM legacy_opening_balances ob
     INNER JOIN ledger_accounts la ON la.id = ob.ledger_account_id
     LEFT JOIN financial_accounts fa ON fa.id = ob.financial_account_id
     WHERE ob.batch_id = $1
     ORDER BY ob.created_at ASC`,
    [batch.id],
  );
  return {
    batch: mapBatchDto(batch),
    openingBalances: obRes.rows.map(mapOpeningBalanceDto),
  };
}

export async function listCutoverBatchRows(
  batchId: string,
  filters: ListCutoverRowsQuery,
  actor: ActorAuthContext,
) {
  assertCutoverPermission(actor, 'finance.cutover.read');
  const conds: string[] = ['r.batch_id = $1'];
  const params: unknown[] = [batchId];
  if (filters.classification) {
    params.push(filters.classification);
    conds.push(`r.classification = $${params.length}`);
  }
  if (filters.eligibilityStatus) {
    params.push(filters.eligibilityStatus);
    conds.push(`r.eligibility_status = $${params.length}`);
  }
  if (filters.sourceRecordType) {
    params.push(filters.sourceRecordType);
    conds.push(`r.source_record_type = $${params.length}`);
  }
  const whereSql = `WHERE ${conds.join(' AND ')}`;
  const countRes = await query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM legacy_cutover_rows r ${whereSql}`,
    params,
  );
  const total = Number(countRes.rows[0]?.count ?? 0);
  const offset = (filters.page - 1) * filters.pageSize;
  const rowsRes = await query<CutoverRowDb>(
    `SELECT r.* FROM legacy_cutover_rows r
     ${whereSql}
     ORDER BY r.created_at ASC, r.id ASC
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, filters.pageSize, offset],
  );
  return {
    batchId,
    items: rowsRes.rows.map(mapRowDto),
    pagination: {
      page: filters.page,
      pageSize: filters.pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / filters.pageSize)),
    },
  };
}

export async function listOpeningBalances(actor: ActorAuthContext) {
  assertCutoverPermission(actor, 'finance.cutover.read');
  const res = await query<OpeningBalanceDb>(
    `SELECT ob.*, la.code AS ledger_account_code, la.name AS ledger_account_name,
            fa.code AS financial_account_code, fa.name AS financial_account_name
     FROM legacy_opening_balances ob
     INNER JOIN ledger_accounts la ON la.id = ob.ledger_account_id
     LEFT JOIN financial_accounts fa ON fa.id = ob.financial_account_id
     ORDER BY ob.cutover_date DESC, ob.created_at DESC`,
  );
  return { items: res.rows.map(mapOpeningBalanceDto) };
}

export async function submitCutoverForApproval(
  batchId: string,
  input: SubmitCutoverApprovalInput,
  actor: ActorAuthContext,
  meta: FinanceMeta,
) {
  assertCutoverPermission(actor, 'finance.cutover.manage');

  return withTransaction(async (client) => {
    const res = await client.query<CutoverBatchDb>(
      `SELECT * FROM legacy_cutover_batches WHERE id = $1 FOR UPDATE`,
      [batchId],
    );
    const batch = res.rows[0];
    if (!batch) {
      throw new AppError(404, 'CUTOVER_BATCH_NOT_FOUND', 'Legacy cutover batch not found.');
    }
    if (batch.status !== 'previewed') {
      throw new AppError(
        409,
        'CUTOVER_INVALID_STATUS',
        `Only previewed cutover batches can be submitted for approval (current: '${batch.status}').`,
      );
    }
    if (batch.target_accounting_scope === 'dry_run_only') {
      throw new AppError(
        409,
        'CUTOVER_DRY_RUN_ONLY',
        'Dry-run preview batches cannot be submitted for execution approval.',
      );
    }
    if (!batch.is_reconciled || toMinorUnits(batch.variance_amount ?? '0') !== 0n) {
      throw new AppError(
        409,
        'CUTOVER_UNRECONCILED_VARIANCE',
        'Cannot submit a cutover batch for approval while reconciliation variance or manual-review items remain.',
      );
    }
    if (Number(batch.ineligible_rows) > 0) {
      throw new AppError(
        409,
        'CUTOVER_INELIGIBLE_RECORDS_PRESENT',
        'Cannot submit a cutover batch for approval while ineligible missing-data records remain.',
      );
    }
    const storedSummary = (batch.reconciliation_summary ?? {}) as Record<string, unknown>;
    const previewFingerprint =
      typeof storedSummary.previewFingerprint === 'string' && /^[0-9a-f]{64}$/.test(storedSummary.previewFingerprint)
        ? storedSummary.previewFingerprint
        : null;
    if (!previewFingerprint) {
      throw new AppError(
        409,
        'PREVIEW_FINGERPRINT_MISSING',
        'Batch preview fingerprint is missing. Generate a fresh preview before submitting for approval.',
      );
    }

    const approval = await createApprovalRequestTx(
      client,
      {
        requestType: 'legacy_cutover',
        targetType: 'legacy_cutover_batch',
        targetId: batch.id,
        amount: batch.source_total_amount,
        reason: input.reason,
        payload: {
          batchId: batch.id,
          batchNumber: batch.batch_number,
          cutoverType: batch.cutover_type,
          cutoverDate: dateStr(batch.cutover_date),
          sourceTable: batch.source_table,
          targetAccountingScope: batch.target_accounting_scope,
          previewFingerprint,
          totalRows: Number(batch.total_rows),
          eligibleRows: Number(batch.eligible_rows),
          openingBalanceRows: Number(batch.opening_balance_rows),
          proposedDebitTotal: batch.proposed_debit_total,
          proposedCreditTotal: batch.proposed_credit_total,
          varianceAmount: batch.variance_amount,
        },
        supersedesRequestId: null,
      },
      meta,
    );

    const upd = await client.query<CutoverBatchDb>(
      `UPDATE legacy_cutover_batches
       SET status = 'pending_approval',
           approval_request_id = $2
       WHERE id = $1
       RETURNING *`,
      [batch.id, approval.id],
    );

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'legacy_cutover_approval_submitted',
      targetType: 'legacy_cutover_batch',
      targetId: batch.id,
      severity: 'warning',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: {
        batchNumber: batch.batch_number,
        approvalRequestId: approval.id,
        approvalRequestNumber: approval.requestNumber,
      },
    });

    return { batch: mapBatchDto(upd.rows[0]!), approvalRequest: approval };
  });
}

export async function cancelCutoverBatch(
  batchId: string,
  input: CancelCutoverBatchInput,
  actor: ActorAuthContext,
  meta: FinanceMeta,
) {
  assertCutoverPermission(actor, 'finance.cutover.manage');

  return withTransaction(async (client) => {
    const res = await client.query<CutoverBatchDb>(
      `SELECT * FROM legacy_cutover_batches WHERE id = $1 FOR UPDATE`,
      [batchId],
    );
    const batch = res.rows[0];
    if (!batch) {
      throw new AppError(404, 'CUTOVER_BATCH_NOT_FOUND', 'Legacy cutover batch not found.');
    }
    if (batch.status !== 'draft' && batch.status !== 'previewed') {
      throw new AppError(
        409,
        'CUTOVER_NOT_CANCELLABLE',
        `Cutover batch in status '${batch.status}' cannot be cancelled.`,
      );
    }

    const upd = await client.query<CutoverBatchDb>(
      `UPDATE legacy_cutover_batches
       SET status = 'cancelled', failure_reason = $2, completed_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [batch.id, input.reason],
    );

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'legacy_cutover_cancelled',
      targetType: 'legacy_cutover_batch',
      targetId: batch.id,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { batchNumber: batch.batch_number, reason: input.reason },
    });

    return { batch: mapBatchDto(upd.rows[0]!) };
  });
}

/**
 * Called exclusively by unified decideApprovalRequest in accountingRepository.ts.
 * Records maker/checker approval metadata ONLY — zero historical GL posting occurs in Part 1.
 */
export async function approveLegacyCutoverApprovalTx(
  client: PoolClient,
  reqRow: { id: string; target_id: string | null; requested_by: string },
  actor: ActorAuthContext,
  meta: FinanceMeta,
): Promise<Record<string, unknown>> {
  if (!reqRow.target_id) {
    throw new AppError(400, 'CUTOVER_TARGET_MISSING', 'Approval request lacks cutover batch reference.');
  }
  const res = await client.query<CutoverBatchDb>(
    `SELECT * FROM legacy_cutover_batches WHERE id = $1 FOR UPDATE`,
    [reqRow.target_id],
  );
  const batch = res.rows[0];
  if (!batch) {
    throw new AppError(404, 'CUTOVER_BATCH_NOT_FOUND', 'Legacy cutover batch not found.');
  }
  if (actor.userId === batch.requested_by) {
    throw new AppError(
      403,
      'SELF_APPROVAL_FORBIDDEN',
      'Requester and checker must be two distinct authorized users.',
    );
  }
  if (!batch.is_reconciled || toMinorUnits(batch.variance_amount ?? '0') !== 0n) {
    throw new AppError(
      409,
      'CUTOVER_UNRECONCILED_VARIANCE',
      'Cannot approve a cutover batch with unexplained reconciliation variance.',
    );
  }
  const storedSummary = (batch.reconciliation_summary ?? {}) as Record<string, unknown>;
  const storedFingerprint =
    typeof storedSummary.previewFingerprint === 'string' && /^[0-9a-f]{64}$/.test(storedSummary.previewFingerprint)
      ? storedSummary.previewFingerprint
      : null;
  const liveScan = await scanAndClassifyCutoverScopeTx(client, {
    cutoverType: batch.cutover_type,
    sourceTable: batch.source_table,
    targetAccountingScope: batch.target_accounting_scope,
    cutoverDate: dateStr(batch.cutover_date)!,
    academicYearId: batch.academic_year_id,
    sourcePeriodStart: dateStr(batch.source_period_start),
    sourcePeriodEnd: dateStr(batch.source_period_end),
  });
  if (storedFingerprint && liveScan.previewFingerprint !== storedFingerprint) {
    throw new AppError(
      409,
      'SOURCE_RECORDS_CHANGED',
      'Underlying legacy source records changed after preview. Generate a fresh preview before approval.',
    );
  }

  await client.query(
    `UPDATE legacy_cutover_batches
     SET status = 'approved', approved_by = $2, approved_at = NOW()
     WHERE id = $1`,
    [batch.id, actor.userId],
  );

  await writeAuditLog(client, {
    actorUserId: meta.actorUserId,
    eventType: 'legacy_cutover_approved',
    targetType: 'legacy_cutover_batch',
    targetId: batch.id,
    severity: 'warning',
    ipAddress: meta.ipAddress,
    userAgent: meta.userAgent,
    metadata: { batchNumber: batch.batch_number, approvalRequestId: reqRow.id },
  });

  return { batchId: batch.id, batchNumber: batch.batch_number, status: 'approved', postedToGl: false };
}

export async function rejectLegacyCutoverApprovalTx(
  client: PoolClient,
  reqRow: { id: string; target_id: string | null },
  reason: string | null,
  meta: FinanceMeta,
): Promise<void> {
  if (!reqRow.target_id) return;
  await client.query(
    `UPDATE legacy_cutover_batches
     SET status = 'rejected', failure_reason = $2, completed_at = NOW()
     WHERE id = $1 AND status = 'pending_approval'`,
    [reqRow.target_id, reason ?? 'Rejected by independent checker.'],
  );
  await writeAuditLog(client, {
    actorUserId: meta.actorUserId,
    eventType: 'legacy_cutover_rejected',
    targetType: 'legacy_cutover_batch',
    targetId: reqRow.target_id,
    severity: 'info',
    ipAddress: meta.ipAddress,
    userAgent: meta.userAgent,
    metadata: { approvalRequestId: reqRow.id, reason },
  });
}

/**
 * Explicit Stage 6G Part 1 boundary guard:
 * Validates permissions and execution gates, but blocks actual historical GL posting
 * until Stage 6G Part 2 is authorized against a verified staging backup.
 */
export function assertCutoverExecutionDisabledInPart1(
  actor: ActorAuthContext,
  batch: {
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
  },
): never {
  assertCutoverPermission(actor, 'finance.cutover.execute');
  validateCutoverExecutionGate(batch);
  throw new AppError(
    501,
    'CUTOVER_EXECUTION_DISABLED_IN_PART_1',
    'Cutover execution is intentionally disabled in Stage 6G Part 1 (foundation only). No historical financial records were modified or posted.',
  );
}
