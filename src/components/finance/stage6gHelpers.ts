import { ApiClientError } from '../../lib/api.ts';
import type {
  CutoverBatchStatus,
  CutoverClassification,
  CutoverExecutionEntryStatus,
  CutoverExecutionStatus,
} from '../../../shared/schemas/finance.ts';
import type {
  CutoverBackupAttestationDto,
  CutoverBatchDto,
  CutoverExecutionAvailabilityDto,
  CutoverRowDto,
} from './types.ts';

export const STAGE6G_UI_PERMISSIONS = [
  'finance.cutover.read',
  'finance.cutover.manage',
  'finance.cutover.approve',
  'finance.cutover.execute',
] as const;

export type Stage6gUiPermission = (typeof STAGE6G_UI_PERMISSIONS)[number];

export const DEFAULT_CUTOVER_CURRENCY = 'BDT' as const;

export const EXECUTION_DISABLED_MESSAGE =
  'Legacy financial cutover execution is currently disabled.';

export const EXECUTION_WARNING_MESSAGE =
  'Executing this operation will post historical financial balances and journal entries. This operation must only proceed after verified backup and reconciliation.';

export const BACKUP_ATTESTATION_NOTICE =
  'The application records the operator declaration only. It does not independently verify backup integrity or restorability.';

export interface Stage6gPermissionActor {
  id?: string;
  role: string;
  permissions: readonly string[];
}

/**
 * Exact permission gate mirroring backend `hasStage6gCutoverPermission`.
 * Students and parents are unconditionally denied.
 */
export function hasStage6gPermissionUi(
  user: Stage6gPermissionActor | null | undefined,
  permission: Stage6gUiPermission,
): boolean {
  if (!user) return false;
  if (user.role === 'student' || user.role === 'parent') return false;
  if (user.role === 'admin') return true;
  return user.permissions.includes(permission);
}

/**
 * Parses a decimal monetary string into exact BigInt minor units (2 decimal places).
 * Never uses floating-point arithmetic.
 */
export function parseMoneyMinorSafe(value: string | number | null | undefined): bigint {
  if (value === null || value === undefined || value === '') return 0n;
  const raw = typeof value === 'number' ? value.toFixed(2) : String(value).trim();
  if (!raw) return 0n;
  const negative = raw.startsWith('-');
  const unsigned = negative ? raw.slice(1) : raw;
  const clean = unsigned.replace(/,/g, '');
  const match = clean.match(/^(\d+)(?:\.(\d{1,2}))?$/);
  if (!match) return 0n;
  const whole = BigInt(match[1]!);
  const frac = BigInt((match[2] ?? '').padEnd(2, '0'));
  const total = whole * 100n + frac;
  return negative ? -total : total;
}

/**
 * Formats exact BigInt minor units as grouped decimal string with zero float rounding.
 */
export function formatMinorUnitsExact(minor: bigint, currencyCode: string = DEFAULT_CUTOVER_CURRENCY): string {
  const negative = minor < 0n;
  const abs = negative ? -minor : minor;
  const whole = abs / 100n;
  const frac = abs % 100n;
  const wholeStr = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const fracStr = frac.toString().padStart(2, '0');
  const sign = negative ? '-' : '';
  return currencyCode ? `${currencyCode} ${sign}${wholeStr}.${fracStr}` : `${sign}${wholeStr}.${fracStr}`;
}

export function formatCutoverMoney(
  value: string | number | null | undefined,
  currencyCode: string = DEFAULT_CUTOVER_CURRENCY,
): string {
  return formatMinorUnitsExact(parseMoneyMinorSafe(value), currencyCode);
}

export function formatCutoverDateTime(ts: string | null | undefined): string {
  if (!ts) return '—';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return ts;
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export interface CutoverDashboardStats {
  totalBatches: number;
  draftBatches: number;
  pendingApprovalBatches: number;
  approvedBatches: number;
  executedBatches: number;
  blockedBatches: number;
  totalSourceRecords: number;
  totalEligibleRecords: number;
  totalManualReviewRecords: number;
  totalVarianceMinor: bigint;
  totalVarianceFormatted: string;
}

/**
 * Computes dashboard KPI figures strictly from real API-loaded batches.
 */
export function computeCutoverDashboardStats(
  batches: ReadonlyArray<CutoverBatchDto>,
  currencyCode: string = DEFAULT_CUTOVER_CURRENCY,
): CutoverDashboardStats {
  let draftBatches = 0;
  let pendingApprovalBatches = 0;
  let approvedBatches = 0;
  let executedBatches = 0;
  let blockedBatches = 0;
  let totalSourceRecords = 0;
  let totalEligibleRecords = 0;
  let totalManualReviewRecords = 0;
  let totalVarianceMinor = 0n;

  for (const b of batches) {
    if (b.status === 'draft' || b.status === 'previewed') draftBatches += 1;
    if (b.status === 'pending_approval') pendingApprovalBatches += 1;
    if (b.status === 'approved') approvedBatches += 1;
    if (b.status === 'completed') executedBatches += 1;

    const varMinor = parseMoneyMinorSafe(b.reconciliation.varianceAmount);
    const isBlocked =
      b.status === 'failed' ||
      b.status === 'rejected' ||
      (!b.reconciliation.isReconciled &&
        b.status !== 'cancelled' &&
        b.status !== 'completed') ||
      b.counts.ineligibleRows > 0 ||
      b.counts.manualReviewRows > 0;
    if (isBlocked) blockedBatches += 1;

    totalSourceRecords += b.counts.totalRows;
    totalEligibleRecords += b.counts.eligibleRows;
    totalManualReviewRecords += b.counts.manualReviewRows;
    totalVarianceMinor += varMinor;
  }

  return {
    totalBatches: batches.length,
    draftBatches,
    pendingApprovalBatches,
    approvedBatches,
    executedBatches,
    blockedBatches,
    totalSourceRecords,
    totalEligibleRecords,
    totalManualReviewRecords,
    totalVarianceMinor,
    totalVarianceFormatted: formatMinorUnitsExact(totalVarianceMinor, currencyCode),
  };
}

export function getCutoverBatchStatusMeta(status: CutoverBatchStatus): {
  label: string;
  badgeClass: string;
} {
  switch (status) {
    case 'completed':
      return { label: 'Executed', badgeClass: 'bg-emerald-50 text-emerald-800 border-emerald-200' };
    case 'approved':
      return { label: 'Approved', badgeClass: 'bg-indigo-50 text-indigo-800 border-indigo-200' };
    case 'pending_approval':
      return { label: 'Pending Approval', badgeClass: 'bg-amber-50 text-amber-800 border-amber-200' };
    case 'executing':
      return { label: 'Executing', badgeClass: 'bg-blue-50 text-blue-800 border-blue-200' };
    case 'previewed':
      return { label: 'Previewed', badgeClass: 'bg-slate-100 text-slate-800 border-slate-300' };
    case 'draft':
      return { label: 'Draft', badgeClass: 'bg-slate-50 text-slate-700 border-slate-200' };
    case 'failed':
      return { label: 'Failed', badgeClass: 'bg-rose-50 text-rose-800 border-rose-200' };
    case 'rejected':
      return { label: 'Rejected', badgeClass: 'bg-rose-50 text-rose-800 border-rose-200' };
    case 'cancelled':
      return { label: 'Cancelled', badgeClass: 'bg-slate-100 text-slate-500 border-slate-200' };
  }
}

export function getCutoverClassificationMeta(classification: CutoverClassification): {
  label: string;
  badgeClass: string;
  group: 'eligible' | 'opening' | 'posted' | 'duplicate' | 'missing' | 'review';
} {
  switch (classification) {
    case 'eligible_row_level_bridge':
      return {
        label: 'Eligible Row Bridge',
        badgeClass: 'bg-emerald-50 text-emerald-800 border-emerald-200',
        group: 'eligible',
      };
    case 'opening_balance_required':
      return {
        label: 'Opening Balance Required',
        badgeClass: 'bg-indigo-50 text-indigo-800 border-indigo-200',
        group: 'opening',
      };
    case 'already_gl_posted':
      return {
        label: 'Already GL Posted',
        badgeClass: 'bg-sky-50 text-sky-800 border-sky-200',
        group: 'posted',
      };
    case 'duplicate_source_record':
      return {
        label: 'Duplicate Source Record',
        badgeClass: 'bg-slate-100 text-slate-700 border-slate-300',
        group: 'duplicate',
      };
    case 'ineligible_missing_source_data':
      return {
        label: 'Missing Source Data',
        badgeClass: 'bg-rose-50 text-rose-800 border-rose-200',
        group: 'missing',
      };
    case 'requires_manual_review':
      return {
        label: 'Manual Review Required',
        badgeClass: 'bg-amber-50 text-amber-800 border-amber-200',
        group: 'review',
      };
  }
}

export function getCutoverExecutionStatusClass(status: CutoverExecutionStatus): string {
  switch (status) {
    case 'completed':
      return 'bg-emerald-50 text-emerald-800 border-emerald-200';
    case 'running':
      return 'bg-blue-50 text-blue-800 border-blue-200';
    case 'failed':
      return 'bg-rose-50 text-rose-800 border-rose-200';
  }
}

export function getCutoverExecutionEntryStatusClass(status: CutoverExecutionEntryStatus): string {
  switch (status) {
    case 'posted':
    case 'opening_balance_posted':
      return 'bg-emerald-50 text-emerald-800 border-emerald-200';
    case 'skipped_already_posted':
      return 'bg-sky-50 text-sky-800 border-sky-200';
    case 'skipped_duplicate':
      return 'bg-slate-100 text-slate-700 border-slate-300';
    case 'blocked':
      return 'bg-rose-50 text-rose-800 border-rose-200';
  }
}

export function filterCutoverRowsClientSide(
  rows: ReadonlyArray<CutoverRowDto>,
  searchTerm: string,
  classificationFilter: '' | CutoverClassification,
): CutoverRowDto[] {
  const q = searchTerm.trim().toLowerCase();
  return rows.filter((row) => {
    if (classificationFilter && row.classification !== classificationFilter) {
      return false;
    }
    if (!q) return true;
    const hay = [
      row.sourceRecordType,
      row.sourceRecordId,
      row.sourceReference ?? '',
      row.exclusionReason ?? '',
      row.targetDebitAccountCode ?? '',
      row.targetCreditAccountCode ?? '',
      row.targetJournalEntryId ?? '',
    ]
      .join(' ')
      .toLowerCase();
    return hay.includes(q);
  });
}

export function extractBatchPreviewFingerprint(batch: CutoverBatchDto | null | undefined): string | null {
  const raw = batch?.reconciliation?.summary?.previewFingerprint;
  return typeof raw === 'string' && /^[0-9a-f]{64}$/.test(raw) ? raw : null;
}

export function extractBatchBlockers(batch: CutoverBatchDto | null | undefined): string[] {
  const raw = batch?.reconciliation?.summary?.blockers;
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
}

export function validateBackupAttestationForm(
  backupReference: string,
  backupVerifiedConfirmed: boolean,
): { valid: boolean; error: string | null } {
  const ref = backupReference.trim();
  if (ref.length < 3) {
    return { valid: false, error: 'Backup reference must be at least 3 characters.' };
  }
  if (ref.length > 200) {
    return { valid: false, error: 'Backup reference cannot exceed 200 characters.' };
  }
  if (!backupVerifiedConfirmed) {
    return {
      valid: false,
      error: 'Confirm that you independently verified the backup before submitting.',
    };
  }
  return { valid: true, error: null };
}

export function evaluateCutoverApprovalEligibility(
  batch: CutoverBatchDto,
  user: Stage6gPermissionActor,
): { canSubmit: boolean; reason: string | null } {
  if (!hasStage6gPermissionUi(user, 'finance.cutover.manage')) {
    return { canSubmit: false, reason: 'Requires finance.cutover.manage permission.' };
  }
  if (batch.status !== 'previewed') {
    return { canSubmit: false, reason: `Batch status is '${batch.status}', not 'previewed'.` };
  }
  if (batch.targetAccountingScope === 'dry_run_only') {
    return {
      canSubmit: false,
      reason: 'Dry-run preview batches are informational only and cannot be submitted for execution approval.',
    };
  }
  if (parseMoneyMinorSafe(batch.reconciliation.varianceAmount) !== 0n || !batch.reconciliation.isReconciled) {
    return {
      canSubmit: false,
      reason: 'Reconciliation must have zero variance and no unresolved blockers before approval submission.',
    };
  }
  if (batch.counts.ineligibleRows > 0) {
    return {
      canSubmit: false,
      reason: `Resolve ${batch.counts.ineligibleRows} missing-data record(s) before submitting for approval.`,
    };
  }
  if (batch.counts.manualReviewRows > 0) {
    return {
      canSubmit: false,
      reason: `Resolve ${batch.counts.manualReviewRows} manual-review record(s) before submitting for approval.`,
    };
  }
  if (!extractBatchPreviewFingerprint(batch)) {
    return {
      canSubmit: false,
      reason: 'Batch is missing a preview fingerprint. Generate a fresh preview first.',
    };
  }
  return { canSubmit: true, reason: null };
}

export function evaluateCutoverExecutionUiState(params: {
  batch: CutoverBatchDto;
  user: Stage6gPermissionActor;
  availability: CutoverExecutionAvailabilityDto | null;
  latestAttestation: CutoverBackupAttestationDto | null;
}): {
  executionEnabled: boolean;
  canShowExecuteAction: boolean;
  canClickExecute: boolean;
  unmetPreconditions: Array<{ code: string; message: string }>;
} {
  const unmet: Array<{ code: string; message: string }> = [];
  const executionEnabled = Boolean(params.availability?.executionEnabled);
  const hasExecutePerm = hasStage6gPermissionUi(params.user, 'finance.cutover.execute');

  if (!executionEnabled) {
    unmet.push({ code: 'CUTOVER_EXECUTION_DISABLED', message: EXECUTION_DISABLED_MESSAGE });
  }
  if (!params.availability?.infrastructureAvailable) {
    unmet.push({
      code: 'DATABASE_UNAVAILABLE',
      message: 'Database infrastructure is unavailable or not yet configured.',
    });
  }
  if (!hasExecutePerm) {
    unmet.push({
      code: 'MISSING_EXECUTE_PERMISSION',
      message: 'Requires finance.cutover.execute permission.',
    });
  }
  if (params.batch.targetAccountingScope === 'dry_run_only') {
    unmet.push({
      code: 'CUTOVER_DRY_RUN_ONLY',
      message: 'Dry-run batches cannot execute into the General Ledger.',
    });
  }
  if (params.batch.status !== 'approved') {
    unmet.push({
      code: 'CUTOVER_NOT_APPROVED',
      message: `Batch must be in 'approved' status (current: '${params.batch.status}').`,
    });
  }
  if (params.batch.approvedBy && params.user.id && params.batch.approvedBy === params.user.id) {
    unmet.push({
      code: 'EXECUTOR_EQUALS_APPROVER_FORBIDDEN',
      message: 'Executing operator must differ from the approving user (no administrator bypass).',
    });
  }
  if (!params.batch.reconciliation.isReconciled || parseMoneyMinorSafe(params.batch.reconciliation.varianceAmount) !== 0n) {
    unmet.push({
      code: 'CUTOVER_UNRECONCILED_VARIANCE',
      message: 'Reconciliation variance must equal exactly zero.',
    });
  }
  if (params.batch.counts.ineligibleRows > 0) {
    unmet.push({
      code: 'CUTOVER_INELIGIBLE_RECORDS_PRESENT',
      message: `${params.batch.counts.ineligibleRows} missing-data record(s) block execution.`,
    });
  }
  if (params.batch.counts.manualReviewRows > 0) {
    unmet.push({
      code: 'CUTOVER_MANUAL_REVIEW_PENDING',
      message: `${params.batch.counts.manualReviewRows} manual-review record(s) block execution.`,
    });
  }
  if (!params.latestAttestation?.backupVerifiedConfirmed) {
    unmet.push({
      code: 'BACKUP_ATTESTATION_REQUIRED',
      message: 'A confirmed operator backup attestation is required before execution.',
    });
  }
  if (!extractBatchPreviewFingerprint(params.batch)) {
    unmet.push({
      code: 'PREVIEW_FINGERPRINT_MISSING',
      message: 'Valid preview fingerprint is missing.',
    });
  }
  for (const b of params.availability?.blockingConditions ?? []) {
    if (!unmet.some((u) => u.code === b.code)) {
      unmet.push(b);
    }
  }

  return {
    executionEnabled,
    canShowExecuteAction: hasExecutePerm,
    canClickExecute: executionEnabled && hasExecutePerm && unmet.length === 0,
    unmetPreconditions: unmet,
  };
}

export function generateCutoverExecutionIdempotencyKey(batchNumber: string): string {
  const safeBatch = batchNumber.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || 'cutover';
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 12)
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return `exec:${safeBatch}:${rand}`;
}

export function formatCutoverApiError(err: unknown, fallback: string): string {
  if (err instanceof ApiClientError) {
    if (err.status === 401) return 'Your session has expired. Please sign in again.';
    if (err.status === 403) {
      return err.message || 'You do not have permission to perform this cutover operation.';
    }
    if (err.status === 503) {
      return err.message || EXECUTION_DISABLED_MESSAGE;
    }
    if (/select\s+|insert\s+|update\s+|delete\s+|constraint|relation\s+/i.test(err.message)) {
      return fallback;
    }
    return err.message || fallback;
  }
  if (err instanceof Error) {
    if (/select\s+|insert\s+|update\s+|delete\s+|constraint|relation\s+/i.test(err.message)) {
      return fallback;
    }
    return err.message || fallback;
  }
  return fallback;
}
