import type { PoolClient } from 'pg';
import type {
  CreateCutoverBackupAttestationInput,
  CutoverBatchStatus,
  CutoverClassification,
  CutoverExecutionEntryStatus,
  CutoverExecutionStatus,
  CutoverSourceRecordType,
  CutoverSourceTable,
  CutoverTargetScope,
  CutoverType,
  ExecuteCutoverBatchInput,
  ListCutoverExecutionEntriesQuery,
  ListCutoverExecutionsQuery,
} from '../../shared/schemas/finance.ts';
import { env, hasDatabaseConfig } from '../config/env.ts';
import { query, withTransaction } from '../db/pool.ts';
import { AppError } from '../lib/errors.ts';
import {
  BACKUP_ATTESTATION_DECLARATION,
  CUTOVER_CURRENCY_CODE,
  buildBalancedCutoverJournalLines,
  collectCutoverExecutionBlockers,
  evaluateCutoverExecutionAvailability,
  hasStage6gCutoverPermission,
  isLegacyCutoverExecutionEnabled,
  sanitizeCutoverExecutionError,
  sourceTableForRecordType,
  validateGuardedCutoverExecutionPreconditions,
  type Stage6gCutoverPermission,
} from '../lib/legacyCutover.ts';
import { fromMinorUnits, toMinorUnits } from '../lib/money.ts';
import {
  postJournalEntryTx,
  type ActorAuthContext,
} from '../repositories/accountingRepository.ts';
import type { FinanceMeta } from '../repositories/financeRepository.ts';
import { writeAuditLog } from '../repositories/userRepository.ts';
import { scanAndClassifyCutoverScopeTx } from './financeLegacyCutoverService.ts';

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

function extractPreviewFingerprint(summaryJson: Record<string, unknown> | null | undefined): string | null {
  const raw = summaryJson?.previewFingerprint;
  return typeof raw === 'string' && /^[0-9a-f]{64}$/.test(raw) ? raw : null;
}

interface CutoverBatchExecDb {
  id: string;
  batch_number: string;
  cutover_type: CutoverType;
  source_table: CutoverSourceTable;
  target_accounting_scope: CutoverTargetScope;
  cutover_date: Date | string;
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
  source_total_amount: string;
  proposed_debit_total: string;
  proposed_credit_total: string;
  opening_balance_total: string;
  variance_amount: string;
  is_reconciled: boolean;
  reconciliation_summary: Record<string, unknown> | null;
  approval_request_id: string | null;
  requested_by: string;
  approved_by: string | null;
  approved_at: Date | string | null;
}

interface ApprovalRowDb {
  id: string;
  request_number: string;
  request_type: string;
  target_id: string | null;
  status: string;
  requested_by: string;
  decided_by: string | null;
  payload_json: Record<string, unknown> | null;
}

interface BackupAttestationDb {
  id: string;
  batch_id: string;
  backup_reference: string;
  backup_verified_confirmed: boolean;
  attestation_note: string | null;
  declaration_text: string;
  attested_by: string;
  attested_by_name?: string | null;
  attested_at: Date | string;
  metadata: Record<string, unknown> | null;
}

interface CutoverExecutionDb {
  id: string;
  batch_id: string;
  approval_request_id: string;
  backup_attestation_id: string;
  approved_preview_fingerprint: string;
  execution_fingerprint: string;
  idempotency_key: string;
  status: CutoverExecutionStatus;
  currency_code: string;
  executed_source_count: number;
  opening_balance_count: number;
  skipped_count: number;
  blocked_count: number;
  journal_entries_created: number;
  account_transactions_created: number;
  total_debit_posted: string;
  total_credit_posted: string;
  requested_by: string;
  approved_by: string;
  executed_by: string;
  executed_by_name?: string | null;
  started_at: Date | string;
  completed_at: Date | string | null;
  failure_code: string | null;
  failure_summary: string | null;
  execution_summary: Record<string, unknown> | null;
}

interface CutoverExecutionEntryDb {
  id: string;
  execution_id: string;
  batch_id: string;
  cutover_row_id: string | null;
  opening_balance_id: string | null;
  source_table: CutoverSourceTable | 'legacy_opening_balances';
  source_record_id: string;
  source_record_type: CutoverSourceRecordType;
  classification: CutoverClassification;
  source_amount: string;
  currency_code: string;
  source_fingerprint: string;
  source_snapshot: Record<string, unknown> | null;
  journal_entry_id: string | null;
  journal_entry_number: string | null;
  financial_account_transaction_id: string | null;
  approval_request_id: string;
  executed_by: string;
  executed_at: Date | string;
  entry_status: CutoverExecutionEntryStatus;
  status_reason: string | null;
}

function mapAttestationDto(r: BackupAttestationDb) {
  return {
    id: r.id,
    batchId: r.batch_id,
    backupReference: r.backup_reference,
    backupVerifiedConfirmed: Boolean(r.backup_verified_confirmed),
    attestationNote: r.attestation_note,
    declarationText: r.declaration_text,
    attestedBy: r.attested_by,
    attestedByName: r.attested_by_name ?? null,
    attestedAt: isoTs(r.attested_at),
    isOperatorDeclarationOnly: true as const,
  };
}

function mapExecutionDto(r: CutoverExecutionDb) {
  return {
    id: r.id,
    batchId: r.batch_id,
    approvalRequestId: r.approval_request_id,
    backupAttestationId: r.backup_attestation_id,
    approvedPreviewFingerprint: r.approved_preview_fingerprint,
    executionFingerprint: r.execution_fingerprint,
    status: r.status,
    currencyCode: r.currency_code,
    executedSourceCount: Number(r.executed_source_count),
    openingBalanceCount: Number(r.opening_balance_count),
    skippedCount: Number(r.skipped_count),
    blockedCount: Number(r.blocked_count),
    journalEntriesCreated: Number(r.journal_entries_created),
    accountTransactionsCreated: Number(r.account_transactions_created),
    totalDebitPosted: fromMinorUnits(toMinorUnits(r.total_debit_posted ?? '0')),
    totalCreditPosted: fromMinorUnits(toMinorUnits(r.total_credit_posted ?? '0')),
    requestedBy: r.requested_by,
    approvedBy: r.approved_by,
    executedBy: r.executed_by,
    executedByName: r.executed_by_name ?? null,
    startedAt: isoTs(r.started_at),
    completedAt: isoTs(r.completed_at),
    failureCode: r.failure_code,
    failureSummary: r.failure_summary,
    executionSummary: r.execution_summary ?? {},
  };
}

function mapExecutionEntryDto(r: CutoverExecutionEntryDb) {
  return {
    id: r.id,
    executionId: r.execution_id,
    batchId: r.batch_id,
    cutoverRowId: r.cutover_row_id,
    openingBalanceId: r.opening_balance_id,
    sourceTable: r.source_table,
    sourceRecordId: r.source_record_id,
    sourceRecordType: r.source_record_type,
    classification: r.classification,
    sourceAmount: fromMinorUnits(toMinorUnits(r.source_amount ?? '0')),
    currencyCode: r.currency_code,
    sourceFingerprint: r.source_fingerprint,
    journalEntryId: r.journal_entry_id,
    journalEntryNumber: r.journal_entry_number,
    financialAccountTransactionId: r.financial_account_transaction_id,
    approvalRequestId: r.approval_request_id,
    executedBy: r.executed_by,
    executedAt: isoTs(r.executed_at),
    entryStatus: r.entry_status,
    statusReason: r.status_reason,
  };
}

async function loadLedgerAccountIdsByCode(client: PoolClient): Promise<Map<string, string>> {
  const res = await client.query<{ id: string; code: string }>(
    `SELECT id, code FROM ledger_accounts WHERE is_active = TRUE`,
  );
  const map = new Map<string, string>();
  for (const row of res.rows) {
    map.set(row.code.trim(), row.id);
  }
  return map;
}

async function loadPreconditionSnapshotTx(
  client: PoolClient,
  batch: CutoverBatchExecDb,
  actorUserId: string,
  featureFlagEnabled: boolean,
  includeLiveScan: boolean,
) {
  let approval: ApprovalRowDb | null = null;
  if (batch.approval_request_id) {
    const aprRes = await client.query<ApprovalRowDb>(
      `SELECT id, request_number, request_type, target_id, status, requested_by, decided_by, payload_json
       FROM finance_approval_requests
       WHERE id = $1
       FOR UPDATE`,
      [batch.approval_request_id],
    );
    approval = aprRes.rows[0] ?? null;
  }

  const attRes = await client.query<BackupAttestationDb>(
    `SELECT id, batch_id, backup_reference, backup_verified_confirmed, attestation_note,
            declaration_text, attested_by, attested_at, metadata
     FROM legacy_cutover_backup_attestations
     WHERE batch_id = $1 AND backup_verified_confirmed = TRUE
     ORDER BY attested_at DESC
     LIMIT 1`,
    [batch.id],
  );
  const attestation = attRes.rows[0] ?? null;

  const execStateRes = await client.query<{ status: string }>(
    `SELECT status FROM legacy_cutover_executions
     WHERE batch_id = $1 AND status IN ('completed', 'running')`,
    [batch.id],
  );
  const hasCompletedExecution = execStateRes.rows.some((r) => r.status === 'completed');
  const hasRunningExecution = execStateRes.rows.some((r) => r.status === 'running');

  let approvalConsumed = false;
  if (approval) {
    const consumedRes = await client.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM legacy_cutover_executions
         WHERE approval_request_id = $1 AND status = 'completed'
       ) AS exists`,
      [approval.id],
    );
    approvalConsumed = Boolean(consumedRes.rows[0]?.exists) || approval.status === 'executed';
  }

  const storedPreviewFingerprint = extractPreviewFingerprint(batch.reconciliation_summary);
  const approvedPreviewFingerprint = extractPreviewFingerprint(approval?.payload_json ?? null);

  let liveScan: Awaited<ReturnType<typeof scanAndClassifyCutoverScopeTx>> | null = null;
  if (includeLiveScan) {
    liveScan = await scanAndClassifyCutoverScopeTx(client, {
      cutoverType: batch.cutover_type,
      sourceTable: batch.source_table,
      targetAccountingScope: batch.target_accounting_scope,
      cutoverDate: dateStr(batch.cutover_date)!,
      academicYearId: batch.academic_year_id,
      sourcePeriodStart: dateStr(batch.source_period_start),
      sourcePeriodEnd: dateStr(batch.source_period_end),
    });
  }

  return {
    approval,
    attestation,
    liveScan,
    preconditions: {
      featureFlagEnabled,
      infrastructureAvailable: true,
      batchStatus: batch.status,
      targetAccountingScope: batch.target_accounting_scope,
      isReconciled: Boolean(batch.is_reconciled),
      varianceAmount: batch.variance_amount ?? '0.00',
      proposedDebitTotal: batch.proposed_debit_total ?? '0.00',
      proposedCreditTotal: batch.proposed_credit_total ?? '0.00',
      ineligibleRows: Number(batch.ineligible_rows),
      manualReviewRows: Number(batch.manual_review_rows),
      eligibleRows: Number(batch.eligible_rows),
      openingBalanceRows: Number(batch.opening_balance_rows),
      approvalRequestId: approval?.id ?? null,
      approvalRequestType: approval?.request_type ?? null,
      approvalTargetId: approval?.target_id ?? null,
      batchId: batch.id,
      approvalStatus: approval?.status ?? null,
      approvalConsumed,
      requestedBy: batch.requested_by,
      approvedBy: batch.approved_by,
      executedBy: actorUserId,
      hasValidBackupAttestation: Boolean(attestation?.backup_verified_confirmed),
      approvedPreviewFingerprint,
      storedPreviewFingerprint,
      livePreviewFingerprint: liveScan?.previewFingerprint ?? null,
      hasCompletedExecution,
      hasRunningExecution,
    },
  };
}

/**
 * Authenticated execution-availability check communicating server flag state,
 * caller permission, infrastructure status, and non-sensitive blocking conditions.
 */
export async function getCutoverExecutionAvailability(
  actor: ActorAuthContext,
  batchId?: string,
) {
  assertCutoverPermission(actor, 'finance.cutover.read');

  const featureFlagEnabled = isLegacyCutoverExecutionEnabled(
    env.LEGACY_FINANCE_CUTOVER_EXECUTION_ENABLED,
  );
  const hasExecutePermission = hasStage6gCutoverPermission(
    actor.role,
    actor.permissions,
    'finance.cutover.execute',
  );
  const infrastructureAvailable = hasDatabaseConfig();

  let batchBlockers: Array<{ code: string; message: string }> = [];
  if (batchId && infrastructureAvailable) {
    try {
      batchBlockers = await withTransaction(async (client) => {
        const res = await client.query<CutoverBatchExecDb>(
          `SELECT * FROM legacy_cutover_batches WHERE id = $1`,
          [batchId],
        );
        const batch = res.rows[0];
        if (!batch) {
          throw new AppError(404, 'CUTOVER_BATCH_NOT_FOUND', 'Legacy cutover batch not found.');
        }
        const snap = await loadPreconditionSnapshotTx(
          client,
          batch,
          actor.userId,
          featureFlagEnabled,
          false,
        );
        return collectCutoverExecutionBlockers(snap.preconditions);
      });
    } catch (err) {
      if (err instanceof AppError && err.statusCode === 404) throw err;
      batchBlockers = [
        {
          code: 'DATABASE_UNAVAILABLE',
          message: 'Unable to inspect batch execution readiness against the database right now.',
        },
      ];
    }
  }

  return evaluateCutoverExecutionAvailability({
    featureFlagEnabled,
    infrastructureAvailable,
    hasExecutePermission,
    batchBlockers,
  });
}

/**
 * Records an immutable operator backup declaration for a cutover batch.
 * Server ALWAYS assigns attested_by from the authenticated session and attested_at via NOW().
 */
export async function createCutoverBackupAttestation(
  batchId: string,
  input: CreateCutoverBackupAttestationInput,
  actor: ActorAuthContext,
  meta: FinanceMeta,
) {
  assertCutoverPermission(actor, 'finance.cutover.manage');

  return withTransaction(async (client) => {
    const batchRes = await client.query<{ id: string; batch_number: string; status: string }>(
      `SELECT id, batch_number, status FROM legacy_cutover_batches WHERE id = $1 FOR UPDATE`,
      [batchId],
    );
    const batch = batchRes.rows[0];
    if (!batch) {
      throw new AppError(404, 'CUTOVER_BATCH_NOT_FOUND', 'Legacy cutover batch not found.');
    }
    if (batch.status === 'completed' || batch.status === 'cancelled' || batch.status === 'rejected') {
      throw new AppError(
        409,
        'CUTOVER_BATCH_TERMINAL',
        `Backup attestations cannot be added to a batch in terminal status '${batch.status}'.`,
      );
    }

    const ins = await client.query<BackupAttestationDb>(
      `INSERT INTO legacy_cutover_backup_attestations (
         batch_id, backup_reference, backup_verified_confirmed, attestation_note,
         declaration_text, attested_by, ip_address, user_agent, metadata
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
       RETURNING id, batch_id, backup_reference, backup_verified_confirmed, attestation_note,
                 declaration_text, attested_by, attested_at, metadata`,
      [
        batch.id,
        input.backupReference,
        input.backupVerifiedConfirmed,
        input.attestationNote ?? null,
        BACKUP_ATTESTATION_DECLARATION,
        actor.userId,
        meta.ipAddress,
        meta.userAgent,
        JSON.stringify({
          batchNumber: batch.batch_number,
          batchStatusAtAttestation: batch.status,
          operatorDeclarationOnly: true,
        }),
      ],
    );

    const attestation = ins.rows[0]!;
    await writeAuditLog(client, {
      actorUserId: actor.userId,
      eventType: 'legacy_cutover_backup_attested',
      targetType: 'legacy_cutover_batch',
      targetId: batch.id,
      severity: 'warning',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: {
        batchNumber: batch.batch_number,
        attestationId: attestation.id,
        backupReference: attestation.backup_reference,
        operatorDeclarationOnly: true,
      },
    });

    return { attestation: mapAttestationDto(attestation) };
  });
}

export async function listCutoverBackupAttestations(batchId: string, actor: ActorAuthContext) {
  assertCutoverPermission(actor, 'finance.cutover.read');

  const res = await query<BackupAttestationDb>(
    `SELECT a.id, a.batch_id, a.backup_reference, a.backup_verified_confirmed,
            a.attestation_note, a.declaration_text, a.attested_by,
            u.full_name AS attested_by_name, a.attested_at, a.metadata
     FROM legacy_cutover_backup_attestations a
     LEFT JOIN users u ON u.id = a.attested_by
     WHERE a.batch_id = $1
     ORDER BY a.attested_at DESC`,
    [batchId],
  );
  return {
    batchId,
    declarationNotice: BACKUP_ATTESTATION_DECLARATION,
    items: res.rows.map(mapAttestationDto),
  };
}

export async function listCutoverExecutions(
  batchId: string,
  filters: ListCutoverExecutionsQuery,
  actor: ActorAuthContext,
) {
  assertCutoverPermission(actor, 'finance.cutover.read');

  const conds: string[] = ['e.batch_id = $1'];
  const params: unknown[] = [batchId];
  if (filters.status) {
    params.push(filters.status);
    conds.push(`e.status = $${params.length}`);
  }
  const whereSql = `WHERE ${conds.join(' AND ')}`;
  const countRes = await query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM legacy_cutover_executions e ${whereSql}`,
    params,
  );
  const total = Number(countRes.rows[0]?.count ?? 0);
  const offset = (filters.page - 1) * filters.pageSize;

  const pageRes = await query<CutoverExecutionDb>(
    `SELECT e.*, u.full_name AS executed_by_name
     FROM legacy_cutover_executions e
     LEFT JOIN users u ON u.id = e.executed_by
     ${whereSql}
     ORDER BY e.started_at DESC
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, filters.pageSize, offset],
  );

  return {
    batchId,
    items: pageRes.rows.map(mapExecutionDto),
    pagination: {
      page: filters.page,
      pageSize: filters.pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / filters.pageSize)),
    },
  };
}

export async function listCutoverExecutionEntries(
  executionId: string,
  filters: ListCutoverExecutionEntriesQuery,
  actor: ActorAuthContext,
) {
  assertCutoverPermission(actor, 'finance.cutover.read');

  const conds: string[] = ['en.execution_id = $1'];
  const params: unknown[] = [executionId];
  if (filters.entryStatus) {
    params.push(filters.entryStatus);
    conds.push(`en.entry_status = $${params.length}`);
  }
  if (filters.sourceRecordType) {
    params.push(filters.sourceRecordType);
    conds.push(`en.source_record_type = $${params.length}`);
  }
  const whereSql = `WHERE ${conds.join(' AND ')}`;
  const countRes = await query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM legacy_cutover_execution_entries en ${whereSql}`,
    params,
  );
  const total = Number(countRes.rows[0]?.count ?? 0);
  const offset = (filters.page - 1) * filters.pageSize;

  const pageRes = await query<CutoverExecutionEntryDb>(
    `SELECT en.*
     FROM legacy_cutover_execution_entries en
     ${whereSql}
     ORDER BY en.executed_at ASC, en.id ASC
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, filters.pageSize, offset],
  );

  return {
    executionId,
    items: pageRes.rows.map(mapExecutionEntryDto),
    pagination: {
      page: filters.page,
      pageSize: filters.pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / filters.pageSize)),
    },
  };
}

async function recordFailedExecutionAuditBestEffort(params: {
  batchId: string;
  approvalRequestId: string | null;
  backupAttestationId: string | null;
  approvedPreviewFingerprint: string | null;
  executionFingerprint: string | null;
  idempotencyKey: string;
  requestedBy: string | null;
  approvedBy: string | null;
  executedBy: string;
  failureCode: string;
  failureSummary: string;
  meta: FinanceMeta;
}) {
  try {
    await withTransaction(async (client) => {
      await writeAuditLog(client, {
        actorUserId: params.executedBy,
        eventType: 'legacy_cutover_execution_failed',
        targetType: 'legacy_cutover_batch',
        targetId: params.batchId,
        severity: 'critical',
        ipAddress: params.meta.ipAddress,
        userAgent: params.meta.userAgent,
        metadata: {
          failureCode: params.failureCode,
          failureSummary: params.failureSummary,
          approvalRequestId: params.approvalRequestId,
          backupAttestationId: params.backupAttestationId,
          idempotencyKey: params.idempotencyKey,
          rolledBack: true,
        },
      });

      const canInsertExecutionRow =
        params.approvalRequestId &&
        params.backupAttestationId &&
        params.approvedPreviewFingerprint &&
        params.executionFingerprint &&
        params.requestedBy &&
        params.approvedBy &&
        params.approvedBy !== params.requestedBy &&
        params.executedBy !== params.approvedBy;

      if (canInsertExecutionRow) {
        await client.query(
          `INSERT INTO legacy_cutover_executions (
             batch_id, approval_request_id, backup_attestation_id,
             approved_preview_fingerprint, execution_fingerprint, idempotency_key,
             status, currency_code, requested_by, approved_by, executed_by,
             completed_at, failure_code, failure_summary, execution_summary
           ) VALUES (
             $1, $2, $3, $4, $5, $6,
             'failed', $7, $8, $9, $10,
             NOW(), $11, $12, $13::jsonb
           )
           ON CONFLICT (idempotency_key) DO NOTHING`,
          [
            params.batchId,
            params.approvalRequestId,
            params.backupAttestationId,
            params.approvedPreviewFingerprint,
            params.executionFingerprint,
            params.idempotencyKey,
            CUTOVER_CURRENCY_CODE,
            params.requestedBy,
            params.approvedBy,
            params.executedBy,
            params.failureCode.slice(0, 100),
            params.failureSummary.slice(0, 500),
            JSON.stringify({ rolledBack: true, approvalConsumed: false }),
          ],
        );
      }
    });
  } catch {
    // Failure-audit recording must never mask the sanitized execution error.
  }
}

/**
 * Guarded Stage 6G Part 2 execution engine.
 * - Enforces permission, strict server-side feature flag, advisory locking,
 *   all 13 preconditions inside a single PostgreSQL transaction, balanced double-entry
 *   journal posting via existing postJournalEntryTx, and atomic approval consumption.
 * - NEVER modifies historical operational tables (student_fee_invoices, fee_payments,
 *   fee_waivers, payment_allocations, or existing journal_entries).
 * - Any error rolls back ALL financial writes and leaves approval unconsumed.
 */
export async function executeCutoverBatch(
  batchId: string,
  input: ExecuteCutoverBatchInput,
  actor: ActorAuthContext,
  meta: FinanceMeta,
) {
  assertCutoverPermission(actor, 'finance.cutover.execute');

  const featureFlagEnabled = isLegacyCutoverExecutionEnabled(
    env.LEGACY_FINANCE_CUTOVER_EXECUTION_ENABLED,
  );
  if (!featureFlagEnabled) {
    throw new AppError(
      503,
      'CUTOVER_EXECUTION_DISABLED',
      'Legacy financial cutover execution is disabled on the server. No historical financial records were modified.',
    );
  }

  if (!hasDatabaseConfig()) {
    throw new AppError(
      503,
      'DATABASE_UNAVAILABLE',
      'Database infrastructure is unavailable. Cutover execution cannot proceed.',
    );
  }

  let failureContext: {
    approvalRequestId: string | null;
    backupAttestationId: string | null;
    approvedPreviewFingerprint: string | null;
    executionFingerprint: string | null;
    requestedBy: string | null;
    approvedBy: string | null;
  } = {
    approvalRequestId: null,
    backupAttestationId: null,
    approvedPreviewFingerprint: null,
    executionFingerprint: null,
    requestedBy: null,
    approvedBy: null,
  };

  try {
    return await withTransaction(async (client) => {
      // Serialize execution attempts per batch via transaction-scoped advisory lock.
      await client.query(
        `SELECT pg_advisory_xact_lock(hashtext('school_monitor_cutover_exec:' || $1::text))`,
        [batchId],
      );

      // Safe idempotent retry: return sanitized prior completed execution if same key succeeded.
      const existingByKey = await client.query<CutoverExecutionDb>(
        `SELECT * FROM legacy_cutover_executions WHERE idempotency_key = $1`,
        [input.idempotencyKey],
      );
      if (existingByKey.rows[0]) {
        const prev = existingByKey.rows[0];
        if (prev.status === 'completed' && prev.batch_id === batchId) {
          return {
            execution: mapExecutionDto(prev),
            alreadyExecuted: true,
          };
        }
        throw new AppError(
          409,
          'CUTOVER_IDEMPOTENCY_KEY_CONFLICT',
          'This idempotency key was already used by a previous execution attempt.',
        );
      }

      const batchRes = await client.query<CutoverBatchExecDb>(
        `SELECT * FROM legacy_cutover_batches WHERE id = $1 FOR UPDATE`,
        [batchId],
      );
      const batch = batchRes.rows[0];
      if (!batch) {
        throw new AppError(404, 'CUTOVER_BATCH_NOT_FOUND', 'Legacy cutover batch not found.');
      }

      const snap = await loadPreconditionSnapshotTx(
        client,
        batch,
        actor.userId,
        featureFlagEnabled,
        true,
      );

      failureContext = {
        approvalRequestId: snap.approval?.id ?? null,
        backupAttestationId: snap.attestation?.id ?? null,
        approvedPreviewFingerprint: snap.preconditions.approvedPreviewFingerprint,
        executionFingerprint: snap.preconditions.livePreviewFingerprint,
        requestedBy: batch.requested_by,
        approvedBy: batch.approved_by,
      };

      // Strictly revalidate ALL 13 preconditions inside the locked transaction.
      validateGuardedCutoverExecutionPreconditions(snap.preconditions);

      const approval = snap.approval!;
      const attestation = snap.attestation!;
      const liveScan = snap.liveScan!;
      const approvedFingerprint = snap.preconditions.approvedPreviewFingerprint!;
      const executionFingerprint = liveScan.previewFingerprint;

      // Load persisted preview rows for deterministic traceability links.
      const previewRowsRes = await client.query<{
        id: string;
        source_record_type: CutoverSourceRecordType;
        source_record_id: string;
        classification: CutoverClassification;
        source_amount: string;
        target_debit_account_code: string | null;
        target_credit_account_code: string | null;
        source_fingerprint: string;
        source_snapshot: Record<string, unknown> | null;
        student_id: string | null;
        financial_account_id: string | null;
        source_date: Date | string | null;
        source_reference: string | null;
        processing_status: string;
      }>(
        `SELECT id, source_record_type, source_record_id, classification, source_amount::text,
                target_debit_account_code, target_credit_account_code, source_fingerprint,
                source_snapshot, student_id, financial_account_id, source_date, source_reference,
                processing_status
         FROM legacy_cutover_rows
         WHERE batch_id = $1
         ORDER BY created_at ASC, id ASC
         FOR UPDATE`,
        [batch.id],
      );

      const ledgerAccountIds = await loadLedgerAccountIdsByCode(client);

      const execIns = await client.query<CutoverExecutionDb>(
        `INSERT INTO legacy_cutover_executions (
           batch_id, approval_request_id, backup_attestation_id,
           approved_preview_fingerprint, execution_fingerprint, idempotency_key,
           status, currency_code, requested_by, approved_by, executed_by, execution_summary
         ) VALUES (
           $1, $2, $3, $4, $5, $6,
           'running', $7, $8, $9, $10, '{}'::jsonb
         )
         RETURNING *`,
        [
          batch.id,
          approval.id,
          attestation.id,
          approvedFingerprint,
          executionFingerprint,
          input.idempotencyKey,
          CUTOVER_CURRENCY_CODE,
          batch.requested_by,
          batch.approved_by!,
          actor.userId,
        ],
      );
      const execution = execIns.rows[0]!;

      let executedSourceCount = 0;
      let openingBalanceCount = 0;
      let skippedCount = 0;
      let blockedCount = 0;
      let journalEntriesCreated = 0;
      let accountTransactionsCreated = 0;
      let totalDebitMinor = 0n;
      let totalCreditMinor = 0n;
      const journalNumbers: string[] = [];

      const cutoverDateStr = dateStr(batch.cutover_date)!;

      for (const row of previewRowsRes.rows) {
        const sourceTable = sourceTableForRecordType(row.source_record_type);

        if (
          row.classification === 'ineligible_missing_source_data' ||
          row.classification === 'requires_manual_review'
        ) {
          blockedCount += 1;
          throw new AppError(
            409,
            row.classification === 'requires_manual_review'
              ? 'CUTOVER_MANUAL_REVIEW_PENDING'
              : 'CUTOVER_INELIGIBLE_RECORDS_PRESENT',
            `Blocked classification '${row.classification}' encountered during execution.`,
          );
        }

        if (row.classification === 'already_gl_posted') {
          skippedCount += 1;
          const existingJeId =
            typeof row.source_snapshot?.journalEntryId === 'string'
              ? row.source_snapshot.journalEntryId
              : typeof row.source_snapshot?.recognitionJournalEntryId === 'string'
                ? row.source_snapshot.recognitionJournalEntryId
                : null;
          await client.query(
            `INSERT INTO legacy_cutover_execution_entries (
               execution_id, batch_id, cutover_row_id, source_table, source_record_id,
               source_record_type, classification, source_amount, currency_code, source_fingerprint,
               source_snapshot, journal_entry_id, approval_request_id, executed_by,
               entry_status, status_reason
             ) VALUES (
               $1, $2, $3, $4, $5,
               $6, $7, $8::numeric, $9, $10,
               $11::jsonb, $12, $13, $14,
               'skipped_already_posted', 'Record already posted in General Ledger; skipped to prevent double counting.'
             )`,
            [
              execution.id,
              batch.id,
              row.id,
              sourceTable,
              row.source_record_id,
              row.source_record_type,
              row.classification,
              row.source_amount,
              CUTOVER_CURRENCY_CODE,
              row.source_fingerprint,
              JSON.stringify(row.source_snapshot ?? {}),
              existingJeId,
              approval.id,
              actor.userId,
            ],
          );
          await client.query(
            `UPDATE legacy_cutover_rows SET processing_status = 'skipped', processed_at = NOW() WHERE id = $1`,
            [row.id],
          );
          continue;
        }

        if (row.classification === 'duplicate_source_record') {
          skippedCount += 1;
          await client.query(
            `INSERT INTO legacy_cutover_execution_entries (
               execution_id, batch_id, cutover_row_id, source_table, source_record_id,
               source_record_type, classification, source_amount, currency_code, source_fingerprint,
               source_snapshot, approval_request_id, executed_by,
               entry_status, status_reason
             ) VALUES (
               $1, $2, $3, $4, $5,
               $6, $7, $8::numeric, $9, $10,
               $11::jsonb, $12, $13,
               'skipped_duplicate', 'Duplicate source record excluded from GL posting.'
             )`,
            [
              execution.id,
              batch.id,
              row.id,
              sourceTable,
              row.source_record_id,
              row.source_record_type,
              row.classification,
              row.source_amount,
              CUTOVER_CURRENCY_CODE,
              row.source_fingerprint,
              JSON.stringify(row.source_snapshot ?? {}),
              approval.id,
              actor.userId,
            ],
          );
          await client.query(
            `UPDATE legacy_cutover_rows SET processing_status = 'skipped', processed_at = NOW() WHERE id = $1`,
            [row.id],
          );
          continue;
        }

        // Build and validate balanced double-entry journal lines (exact BigInt minor units).
        const debitLedgerAccountId = row.target_debit_account_code
          ? ledgerAccountIds.get(row.target_debit_account_code)
          : undefined;
        const creditLedgerAccountId = row.target_credit_account_code
          ? ledgerAccountIds.get(row.target_credit_account_code)
          : undefined;

        const entryDate =
          row.classification === 'eligible_row_level_bridge' && dateStr(row.source_date)
            ? dateStr(row.source_date)!
            : cutoverDateStr;

        const built = buildBalancedCutoverJournalLines({
          classification: row.classification,
          sourceRecordType: row.source_record_type,
          debitAccountCode: row.target_debit_account_code,
          creditAccountCode: row.target_credit_account_code,
          debitLedgerAccountId,
          creditLedgerAccountId,
          amount: row.source_amount,
          studentId: row.student_id,
          financialAccountId: row.financial_account_id,
          memo: `Cutover ${batch.batch_number} ${row.source_record_type} ${row.source_reference ?? row.source_record_id}`,
        });

        const postedJe = await postJournalEntryTx(
          client,
          {
            entryDate,
            sourceType: built.sourceType,
            sourceId: row.source_record_id,
            description: `Legacy cutover (${batch.batch_number}) — ${row.source_record_type} ${row.source_reference ?? row.source_record_id}`,
            lines: built.lines,
            idempotencyKey: `cutover:${batch.id}:${row.source_record_type}:${row.source_record_id}`,
            approvalRequestId: approval.id,
            approvedBy: batch.approved_by,
            allowControlAccounts: true,
            allowSoftClosedOverride: false,
          },
          {
            actorUserId: actor.userId,
            ipAddress: meta.ipAddress,
            userAgent: meta.userAgent,
          },
        );

        if (!postedJe.alreadyExisted) {
          journalEntriesCreated += 1;
          journalNumbers.push(postedJe.entryNumber);
        }

        let finAcctTxId: string | null = null;
        if (
          row.classification === 'eligible_row_level_bridge' &&
          row.source_record_type === 'fee_payment' &&
          row.financial_account_id
        ) {
          const finTxIns = await client.query<{ id: string }>(
            `INSERT INTO financial_account_transactions (
               financial_account_id, journal_entry_id, transaction_date, direction,
               amount, source_type, source_id, external_reference, description, recorded_by
             ) VALUES (
               $1, $2, $3::date, 'inflow',
               $4::numeric, 'legacy_bridge', $5, $6, $7, $8
             )
             RETURNING id`,
            [
              row.financial_account_id,
              postedJe.id,
              entryDate,
              built.amountFormatted,
              row.source_record_id,
              row.source_reference ?? batch.batch_number,
              `Legacy cutover bridge (${batch.batch_number})`,
              actor.userId,
            ],
          );
          finAcctTxId = finTxIns.rows[0]!.id;
          accountTransactionsCreated += 1;
        }

        totalDebitMinor += built.amountMinor;
        totalCreditMinor += built.amountMinor;

        const isOpeningBalance = row.classification === 'opening_balance_required';
        if (isOpeningBalance) {
          openingBalanceCount += 1;
        } else {
          executedSourceCount += 1;
        }

        await client.query(
          `INSERT INTO legacy_cutover_execution_entries (
             execution_id, batch_id, cutover_row_id, source_table, source_record_id,
             source_record_type, classification, source_amount, currency_code, source_fingerprint,
             source_snapshot, journal_entry_id, journal_entry_number, financial_account_transaction_id,
             approval_request_id, executed_by, entry_status, status_reason
           ) VALUES (
             $1, $2, $3, $4, $5,
             $6, $7, $8::numeric, $9, $10,
             $11::jsonb, $12, $13, $14,
             $15, $16, $17, $18
           )`,
          [
            execution.id,
            batch.id,
            row.id,
            sourceTable,
            row.source_record_id,
            row.source_record_type,
            row.classification,
            built.amountFormatted,
            CUTOVER_CURRENCY_CODE,
            row.source_fingerprint,
            JSON.stringify(row.source_snapshot ?? {}),
            postedJe.id,
            postedJe.entryNumber,
            finAcctTxId,
            approval.id,
            actor.userId,
            isOpeningBalance ? 'opening_balance_posted' : 'posted',
            isOpeningBalance
              ? 'Opening balance journal entry posted once without fabricating historical account transactions.'
              : 'Row-level legacy bridge journal entry posted with source traceability.',
          ],
        );

        await client.query(
          `UPDATE legacy_cutover_rows
           SET processing_status = $2,
               target_journal_entry_id = $3,
               processed_at = NOW()
           WHERE id = $1`,
          [row.id, isOpeningBalance ? 'skipped' : 'migrated', postedJe.id],
        );
      }

      if (totalDebitMinor !== totalCreditMinor) {
        throw new AppError(
          409,
          'CUTOVER_UNBALANCED_JOURNALS',
          'Execution aborted because posted debit and credit totals did not balance.',
        );
      }

      const executionSummary = {
        batchNumber: batch.batch_number,
        backupAttestationId: attestation.id,
        backupReference: attestation.backup_reference,
        journalNumbers: journalNumbers.slice(0, 50),
        operatorDeclarationOnly: true,
        approvalConsumed: true,
      };

      const completedExec = await client.query<CutoverExecutionDb>(
        `UPDATE legacy_cutover_executions
         SET status = 'completed',
             executed_source_count = $2,
             opening_balance_count = $3,
             skipped_count = $4,
             blocked_count = $5,
             journal_entries_created = $6,
             account_transactions_created = $7,
             total_debit_posted = $8::numeric,
             total_credit_posted = $9::numeric,
             completed_at = NOW(),
             execution_summary = $10::jsonb
         WHERE id = $1
         RETURNING *`,
        [
          execution.id,
          executedSourceCount,
          openingBalanceCount,
          skippedCount,
          blockedCount,
          journalEntriesCreated,
          accountTransactionsCreated,
          fromMinorUnits(totalDebitMinor),
          fromMinorUnits(totalCreditMinor),
          JSON.stringify(executionSummary),
        ],
      );

      await client.query(
        `UPDATE legacy_cutover_batches
         SET status = 'completed',
             migrated_rows = $2,
             skipped_rows = $3,
             failed_rows = 0,
             executed_by = $4,
             executed_at = NOW(),
             completed_at = NOW()
         WHERE id = $1`,
        [batch.id, executedSourceCount, skippedCount + openingBalanceCount, actor.userId],
      );

      // Consume the unified approval request ONLY on successful execution.
      await client.query(
        `UPDATE finance_approval_requests
         SET status = 'executed',
             executed_at = NOW(),
             executed_by = $2,
             execution_result_json = $3::jsonb
         WHERE id = $1`,
        [
          approval.id,
          actor.userId,
          JSON.stringify({
            executionId: execution.id,
            batchId: batch.id,
            batchNumber: batch.batch_number,
            journalEntriesCreated,
            accountTransactionsCreated,
            totalDebitPosted: fromMinorUnits(totalDebitMinor),
            totalCreditPosted: fromMinorUnits(totalCreditMinor),
          }),
        ],
      );

      await writeAuditLog(client, {
        actorUserId: actor.userId,
        eventType: 'legacy_cutover_executed',
        targetType: 'legacy_cutover_batch',
        targetId: batch.id,
        severity: 'warning',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: {
          executionId: execution.id,
          batchNumber: batch.batch_number,
          approvalRequestId: approval.id,
          backupAttestationId: attestation.id,
          executedSourceCount,
          openingBalanceCount,
          skippedCount,
          journalEntriesCreated,
          accountTransactionsCreated,
          totalDebitPosted: fromMinorUnits(totalDebitMinor),
          totalCreditPosted: fromMinorUnits(totalCreditMinor),
        },
      });

      return {
        execution: mapExecutionDto(completedExec.rows[0]!),
        alreadyExecuted: false,
      };
    });
  } catch (err) {
    const sanitized = sanitizeCutoverExecutionError(err);
    await recordFailedExecutionAuditBestEffort({
      batchId,
      approvalRequestId: failureContext.approvalRequestId,
      backupAttestationId: failureContext.backupAttestationId,
      approvedPreviewFingerprint: failureContext.approvedPreviewFingerprint,
      executionFingerprint: failureContext.executionFingerprint,
      idempotencyKey: input.idempotencyKey,
      requestedBy: failureContext.requestedBy,
      approvedBy: failureContext.approvedBy,
      executedBy: actor.userId,
      failureCode: sanitized.code,
      failureSummary: sanitized.message,
      meta,
    });
    if (err instanceof AppError) {
      throw err;
    }
    throw new AppError(
      sanitized.code === 'CUTOVER_CONCURRENCY_CONFLICT' ||
        sanitized.code === 'CUTOVER_DUPLICATE_CONFLICT' ||
        sanitized.code === 'CUTOVER_INTEGRITY_CONSTRAINT'
        ? 409
        : 500,
      sanitized.code,
      sanitized.message,
    );
  }
}
