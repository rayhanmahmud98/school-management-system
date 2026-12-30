import { ApiClientError } from '../../lib/api.ts';
import type {
  PaymentImportBatchDto,
  PaymentImportBatchStatusDto,
  PaymentImportRowProcessingStatusDto,
  PaymentImportRowValidationStatusDto,
} from './types.ts';

export const STAGE6F_UI_PERMISSIONS = [
  'finance.imports.read',
  'finance.imports.create',
  'finance.imports.execute',
] as const;

export type Stage6fUiPermission = (typeof STAGE6F_UI_PERMISSIONS)[number];

/** Must mirror server-side PAYMENT_IMPORT_MAX_CSV_BYTES (2 MB raw CSV). */
export const PAYMENT_IMPORT_MAX_CSV_BYTES = 2 * 1024 * 1024;

export const ALL_OR_NOTHING_WARNING =
  'All-or-nothing import: if any row fails server-side revalidation or payment processing, the entire financial transaction will roll back.';

export interface Stage6fPermissionActor {
  role: string;
  permissions: readonly string[];
}

/**
 * Exact permission gate mirroring backend `hasStage6fImportPermission`.
 * Students and parents are unconditionally denied; zero fallback permissions exist.
 */
export function hasStage6fPermissionUi(
  user: Stage6fPermissionActor | null | undefined,
  permission: Stage6fUiPermission,
): boolean {
  if (!user) return false;
  if (user.role === 'student' || user.role === 'parent') return false;
  if (user.role === 'admin') return true;
  return user.permissions.includes(permission);
}

export interface CsvFileMetaInput {
  name: string;
  size: number;
  type?: string;
}

export interface CsvFileValidationResult {
  valid: boolean;
  error: string | null;
}

const DISALLOWED_SPREADSHEET_EXTENSIONS = ['.xlsx', '.xls', '.xlsm', '.xlsb', '.ods', '.numbers'];

/**
 * Safe client-side CSV file validation before reading or uploading.
 * Backend validation remains authoritative.
 */
export function validatePaymentImportCsvFileMeta(
  file: CsvFileMetaInput | null | undefined,
): CsvFileValidationResult {
  if (!file) {
    return { valid: false, error: 'Select a CSV file to upload.' };
  }
  const trimmedName = file.name.trim();
  if (!trimmedName || trimmedName.length > 255) {
    return { valid: false, error: 'Filename must be between 1 and 255 characters.' };
  }
  if (trimmedName.includes('..') || trimmedName.includes('/') || trimmedName.includes('\\')) {
    return { valid: false, error: 'Filename contains disallowed path characters.' };
  }
  const lower = trimmedName.toLowerCase();
  if (DISALLOWED_SPREADSHEET_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
    return {
      valid: false,
      error: 'Only CSV (.csv) files are supported. Excel spreadsheets (.xlsx/.xls) are not permitted.',
    };
  }
  if (!lower.endsWith('.csv')) {
    return { valid: false, error: 'Only .csv files are accepted for payment imports.' };
  }
  if (!Number.isFinite(file.size) || file.size <= 0) {
    return { valid: false, error: 'The selected CSV file is empty.' };
  }
  if (file.size > PAYMENT_IMPORT_MAX_CSV_BYTES) {
    return {
      valid: false,
      error: 'CSV file exceeds the 2 MB maximum upload limit. Split the file into smaller batches.',
    };
  }
  return { valid: true, error: null };
}

/**
 * Reads a browser File into raw base64 string (data-URI prefix stripped) with optional progress reporting.
 */
export function readFileAsBase64(
  file: File,
  onProgress?: (percent: number) => void,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onprogress = (ev) => {
      if (onProgress && ev.lengthComputable && ev.total > 0) {
        onProgress(Math.min(99, Math.round((ev.loaded / ev.total) * 100)));
      }
    };
    reader.onerror = () => {
      reject(new Error('Unable to read the selected CSV file. Please try again.'));
    };
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== 'string') {
        reject(new Error('Unexpected file reader result.'));
        return;
      }
      const commaIndex = result.indexOf(',');
      const base64 = commaIndex >= 0 ? result.slice(commaIndex + 1) : result;
      if (!base64.trim()) {
        reject(new Error('The selected CSV file contains no readable data.'));
        return;
      }
      if (onProgress) onProgress(100);
      resolve(base64);
    };
    reader.readAsDataURL(file);
  });
}

export function mapPaymentImportStatusLabel(
  status: PaymentImportBatchStatusDto,
  isProcessing = false,
): string {
  if (isProcessing) return 'Processing';
  switch (status) {
    case 'previewed':
      return 'Ready for confirmation';
    case 'blocked':
      return 'Blocked';
    case 'executed':
      return 'Completed';
    case 'failed':
      return 'Failed';
    case 'cancelled':
      return 'Cancelled';
    default:
      return String(status);
  }
}

export function getPaymentImportStatusBadgeClass(
  status: PaymentImportBatchStatusDto,
  isProcessing = false,
): string {
  if (isProcessing) {
    return 'bg-indigo-50 text-indigo-700 border-indigo-200';
  }
  switch (status) {
    case 'previewed':
      return 'bg-indigo-50 text-indigo-700 border-indigo-200';
    case 'blocked':
      return 'bg-amber-50 text-amber-800 border-amber-200';
    case 'executed':
      return 'bg-emerald-50 text-emerald-700 border-emerald-200';
    case 'failed':
      return 'bg-rose-50 text-rose-700 border-rose-200';
    case 'cancelled':
      return 'bg-slate-100 text-slate-600 border-slate-200';
    default:
      return 'bg-slate-100 text-slate-600 border-slate-200';
  }
}

export function mapRowValidationLabel(status: PaymentImportRowValidationStatusDto): string {
  switch (status) {
    case 'valid':
      return 'Valid';
    case 'invalid':
      return 'Invalid';
    case 'duplicate':
      return 'Duplicate';
    default:
      return String(status);
  }
}

export function getRowValidationBadgeClass(status: PaymentImportRowValidationStatusDto): string {
  switch (status) {
    case 'valid':
      return 'bg-emerald-50 text-emerald-700 border-emerald-200';
    case 'invalid':
      return 'bg-rose-50 text-rose-700 border-rose-200';
    case 'duplicate':
      return 'bg-amber-50 text-amber-800 border-amber-200';
    default:
      return 'bg-slate-100 text-slate-600 border-slate-200';
  }
}

export function mapRowProcessingLabel(status: PaymentImportRowProcessingStatusDto): string {
  switch (status) {
    case 'pending':
      return 'Pending';
    case 'committed':
      return 'Committed';
    case 'rolled_back':
      return 'Rolled back';
    case 'skipped_blocked':
      return 'Skipped / Blocked';
    default:
      return String(status);
  }
}

export function getRowProcessingBadgeClass(status: PaymentImportRowProcessingStatusDto): string {
  switch (status) {
    case 'committed':
      return 'bg-emerald-50 text-emerald-700 border-emerald-200';
    case 'rolled_back':
      return 'bg-rose-50 text-rose-700 border-rose-200';
    case 'skipped_blocked':
      return 'bg-amber-50 text-amber-800 border-amber-200';
    case 'pending':
    default:
      return 'bg-slate-100 text-slate-600 border-slate-200';
  }
}

export interface PaymentImportBatchActions {
  canView: boolean;
  canExecute: boolean;
  canCancel: boolean;
  canRefresh: boolean;
  executeBlockReason: string | null;
}

/**
 * Determines which batch actions are permitted in the UI based on BOTH
 * backend-reported batch state/readiness and exact `finance.imports.*` permissions.
 */
export function getPaymentImportBatchActions(
  batch: Pick<
    PaymentImportBatchDto,
    'status' | 'canExecute' | 'validRows' | 'invalidRows' | 'duplicateRows' | 'blockers'
  >,
  user: Stage6fPermissionActor | null | undefined,
  isProcessing = false,
): PaymentImportBatchActions {
  const canRead = hasStage6fPermissionUi(user, 'finance.imports.read');
  const canCreate = hasStage6fPermissionUi(user, 'finance.imports.create');
  const canExecPerm = hasStage6fPermissionUi(user, 'finance.imports.execute');

  let executeBlockReason: string | null = null;
  if (isProcessing) {
    executeBlockReason = 'Execution is currently in progress. Wait for server confirmation.';
  } else if (!canExecPerm) {
    executeBlockReason = 'Requires finance.imports.execute permission.';
  } else if (batch.status === 'executed') {
    executeBlockReason = 'This batch has already been executed.';
  } else if (batch.status === 'cancelled') {
    executeBlockReason = 'This batch has been cancelled.';
  } else if (batch.status === 'failed') {
    executeBlockReason = 'This batch previously failed and rolled back. Re-upload a corrected CSV.';
  } else if (batch.status !== 'previewed') {
    executeBlockReason =
      batch.blockers?.[0] || 'Batch is blocked and cannot be executed until all rows are valid.';
  } else if (batch.invalidRows > 0 || batch.duplicateRows > 0) {
    executeBlockReason =
      'Invalid or duplicate rows block all-or-nothing execution. Fix the CSV and re-upload.';
  } else if (batch.validRows <= 0) {
    executeBlockReason = 'Batch contains no valid payment rows to execute.';
  } else if (!batch.canExecute) {
    executeBlockReason = batch.blockers?.[0] || 'Batch is not ready for execution.';
  }

  const canExecute = executeBlockReason === null;
  const canCancel =
    !isProcessing &&
    canCreate &&
    (batch.status === 'previewed' || batch.status === 'blocked');

  return {
    canView: canRead,
    canExecute,
    canCancel,
    canRefresh: canRead && !isProcessing,
    executeBlockReason,
  };
}

export interface LoadedImportDashboardStats {
  totalBatches: number;
  loadedBatchCount: number;
  isPartialView: boolean;
  blockedCount: number;
  readyForConfirmationCount: number;
  completedCount: number;
  failedCount: number;
  cancelledCount: number;
  totalLoadedRows: number;
  processedPaymentsCount: number;
  invalidOrDuplicateRowsCount: number;
}

/**
 * Computes display-only dashboard counts strictly from backend-returned batches.
 * Never fabricates metrics and never sums authoritative financial currency totals in React.
 */
export function computeLoadedImportDashboardStats(
  batches: ReadonlyArray<PaymentImportBatchDto>,
  totalFromPagination: number,
): LoadedImportDashboardStats {
  let blockedCount = 0;
  let readyForConfirmationCount = 0;
  let completedCount = 0;
  let failedCount = 0;
  let cancelledCount = 0;
  let totalLoadedRows = 0;
  let processedPaymentsCount = 0;
  let invalidOrDuplicateRowsCount = 0;

  for (const b of batches) {
    if (b.status === 'blocked') blockedCount += 1;
    else if (b.status === 'previewed') readyForConfirmationCount += 1;
    else if (b.status === 'executed') completedCount += 1;
    else if (b.status === 'failed') failedCount += 1;
    else if (b.status === 'cancelled') cancelledCount += 1;

    totalLoadedRows += Number(b.totalRows) || 0;
    invalidOrDuplicateRowsCount += (Number(b.invalidRows) || 0) + (Number(b.duplicateRows) || 0);

    if (b.status === 'executed') {
      const summaryCount = b.processingSummary?.executedPaymentCount;
      if (typeof summaryCount === 'number' && Number.isFinite(summaryCount)) {
        processedPaymentsCount += summaryCount;
      } else {
        processedPaymentsCount += Number(b.validRows) || 0;
      }
    }
  }

  const safeTotal = Math.max(batches.length, Number.isFinite(totalFromPagination) ? totalFromPagination : 0);
  return {
    totalBatches: safeTotal,
    loadedBatchCount: batches.length,
    isPartialView: safeTotal > batches.length,
    blockedCount,
    readyForConfirmationCount,
    completedCount,
    failedCount,
    cancelledCount,
    totalLoadedRows,
    processedPaymentsCount,
    invalidOrDuplicateRowsCount,
  };
}

/**
 * Client-side search across the currently loaded page of payment import batches.
 */
export function filterImportBatchesClientSide(
  batches: ReadonlyArray<PaymentImportBatchDto>,
  searchTerm: string,
): PaymentImportBatchDto[] {
  const q = searchTerm.trim().toLowerCase();
  if (!q) return [...batches];
  return batches.filter((b) => {
    const fields = [
      b.batchNumber,
      b.originalFilename,
      b.financialAccountCode ?? '',
      b.financialAccountName ?? '',
      b.uploadedByName ?? '',
      b.executedByName ?? '',
    ];
    return fields.some((f) => f.toLowerCase().includes(q));
  });
}

function sanitizeMessageText(raw: string, fallback: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  if (/\b(SELECT|INSERT|UPDATE|DELETE)\b.*\b(FROM|INTO|SET)\b/i.test(trimmed)) {
    return fallback;
  }
  if (/stack|syntaxerror|pg_|relation\s+"|column\s+"/i.test(trimmed)) {
    return fallback;
  }
  return trimmed.slice(0, 320);
}

/**
 * Maps API errors into safe, user-actionable messages with explicit HTTP 409 / duplicate / 403 / 413 / 503 handling.
 */
export function formatPaymentImportApiError(err: unknown, fallback: string): string {
  if (err instanceof ApiClientError) {
    if (err.status === 409) {
      return sanitizeMessageText(
        err.message,
        'Conflict: this batch was already processed, cancelled, or modified. Refresh the batch to see the latest status.',
      );
    }
    if (err.status === 403) {
      return sanitizeMessageText(
        err.message,
        'You do not have permission to perform this payment import action.',
      );
    }
    if (err.status === 413) {
      return 'The uploaded CSV payload exceeds the server size limit (2 MB raw CSV maximum).';
    }
    if (err.status === 503) {
      return 'The database service is currently unavailable. No changes were committed.';
    }
    return sanitizeMessageText(err.message, fallback);
  }
  if (err instanceof Error) {
    return sanitizeMessageText(err.message, fallback);
  }
  return fallback;
}

export function getProcessedPaymentCountForBatch(batch: PaymentImportBatchDto): number {
  if (batch.status !== 'executed') return 0;
  const summaryCount = batch.processingSummary?.executedPaymentCount;
  if (typeof summaryCount === 'number' && Number.isFinite(summaryCount)) {
    return summaryCount;
  }
  return Number(batch.validRows) || 0;
}

export function generateImportIdempotencyKey(prefix: 'preview' | 'execute'): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `imp-${prefix}-${globalThis.crypto.randomUUID()}`;
  }
  return `imp-${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}
