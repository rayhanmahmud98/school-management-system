import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Ban,
  CheckCircle2,
  Eye,
  FileSpreadsheet,
  Loader2,
  Play,
  Receipt,
  RefreshCw,
  ShieldAlert,
  X,
  XCircle,
} from 'lucide-react';
import type { AuthenticatedUser } from '../../../shared/schemas/auth.ts';
import { apiRequest } from '../../lib/api.ts';
import {
  ALL_OR_NOTHING_WARNING,
  formatPaymentImportApiError,
  generateImportIdempotencyKey,
  getPaymentImportBatchActions,
  getPaymentImportStatusBadgeClass,
  getRowProcessingBadgeClass,
  getRowValidationBadgeClass,
  mapPaymentImportStatusLabel,
  mapRowProcessingLabel,
  mapRowValidationLabel,
} from './stage6fHelpers.ts';
import {
  labelize,
  type PaymentImportBatchDetailResponseDto,
  type PaymentImportBatchDto,
  type PaymentImportCancelResponseDto,
  type PaymentImportExecuteResponseDto,
  type PaymentImportPaginationDto,
  type PaymentImportResultSummaryDto,
  type PaymentImportRowDetailResponseDto,
  type PaymentImportRowDto,
  type PaymentImportRowProcessingStatusDto,
  type PaymentImportRowValidationStatusDto,
  type PaymentImportResultsResponseDto,
  type PaymentImportRowsResponseDto,
} from './types.ts';

interface PaymentImportDetailPanelProps {
  currentUser: AuthenticatedUser;
  batchId: string;
  initialBatch?: PaymentImportBatchDto | null;
  initialRows?: PaymentImportRowDto[] | null;
  money: (val: number | string) => string;
  onBack: () => void;
  onBatchChanged: (updated: PaymentImportBatchDto) => void;
  onOpenReceipts: (paymentId: string) => void;
}

const ROWS_PAGE_SIZE = 50;

function formatDateTime(ts: string | null | undefined): string {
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

export function PaymentImportDetailPanel({
  currentUser,
  batchId,
  initialBatch = null,
  initialRows = null,
  money,
  onBack,
  onBatchChanged,
  onOpenReceipts,
}: PaymentImportDetailPanelProps) {
  const [batch, setBatch] = useState<PaymentImportBatchDto | null>(initialBatch);
  const [resultSummary, setResultSummary] = useState<PaymentImportResultSummaryDto | null>(null);
  const [rows, setRows] = useState<PaymentImportRowDto[]>(initialRows ?? []);
  const [rowsPagination, setRowsPagination] = useState<PaymentImportPaginationDto>({
    page: 1,
    pageSize: ROWS_PAGE_SIZE,
    total: initialRows?.length ?? 0,
    totalPages: 1,
  });

  const [validationFilter, setValidationFilter] = useState<'' | PaymentImportRowValidationStatusDto>('');
  const [processingFilter, setProcessingFilter] = useState<'' | PaymentImportRowProcessingStatusDto>('');
  const [rowsPage, setRowsPage] = useState(1);

  const [loadingDetail, setLoadingDetail] = useState(!initialBatch);
  const [loadingRows, setLoadingRows] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [inspectedRow, setInspectedRow] = useState<PaymentImportRowDto | null>(null);
  const [loadingInspectRow, setLoadingInspectRow] = useState(false);

  const [showExecuteModal, setShowExecuteModal] = useState(false);
  const [confirmChecked, setConfirmChecked] = useState(false);
  const [isExecuting, setIsExecuting] = useState(false);
  const [executeIdempotencyKey, setExecuteIdempotencyKey] = useState('');
  const executingRef = useRef(false);

  const [showCancelModal, setShowCancelModal] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [isCancelling, setIsCancelling] = useState(false);
  const cancellingRef = useRef(false);

  const loadBatchDetail = useCallback(async () => {
    setLoadingDetail(true);
    setError(null);
    try {
      const res = await apiRequest<PaymentImportBatchDetailResponseDto>(
        `/api/finance/imports/payments/batches/${batchId}`,
      );
      setBatch(res.batch);
      setResultSummary(res.resultSummary);
      if (!validationFilter && !processingFilter && rowsPage === 1) {
        setRows(res.rows.slice(0, ROWS_PAGE_SIZE));
        setRowsPagination({
          page: 1,
          pageSize: ROWS_PAGE_SIZE,
          total: res.rows.length,
          totalPages: Math.max(1, Math.ceil(res.rows.length / ROWS_PAGE_SIZE)),
        });
      }
      onBatchChanged(res.batch);
    } catch (err) {
      setError(formatPaymentImportApiError(err, 'Unable to load payment import batch details.'));
    } finally {
      setLoadingDetail(false);
    }
  }, [batchId, onBatchChanged, processingFilter, rowsPage, validationFilter]);

  const loadRows = useCallback(
    async (page: number, valStatus: string, procStatus: string) => {
      setLoadingRows(true);
      try {
        const params = new URLSearchParams();
        params.set('page', String(page));
        params.set('pageSize', String(ROWS_PAGE_SIZE));
        if (valStatus) params.set('validationStatus', valStatus);
        if (procStatus) params.set('processingStatus', procStatus);
        const res = await apiRequest<PaymentImportRowsResponseDto>(
          `/api/finance/imports/payments/batches/${batchId}/rows?${params.toString()}`,
        );
        setRows(res.items);
        setRowsPagination(res.pagination);
      } catch (err) {
        setError(formatPaymentImportApiError(err, 'Unable to load batch rows.'));
      } finally {
        setLoadingRows(false);
      }
    },
    [batchId],
  );

  const refreshResults = useCallback(async () => {
    setError(null);
    setNotice(null);
    setLoadingDetail(true);
    try {
      const res = await apiRequest<PaymentImportResultsResponseDto>(
        `/api/finance/imports/payments/batches/${batchId}/results`,
      );
      setBatch(res.batch);
      setResultSummary(res.resultSummary);
      onBatchChanged(res.batch);
      await loadRows(rowsPage, validationFilter, processingFilter);
      setNotice('Batch status and processing results refreshed from the server.');
    } catch (err) {
      setError(formatPaymentImportApiError(err, 'Unable to refresh batch results.'));
    } finally {
      setLoadingDetail(false);
    }
  }, [batchId, loadRows, onBatchChanged, processingFilter, rowsPage, validationFilter]);

  useEffect(() => {
    void loadBatchDetail();
    // Load initial detail once per batchId change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [batchId]);

  useEffect(() => {
    if (!batch) return;
    if (rowsPage === 1 && !validationFilter && !processingFilter) {
      return;
    }
    void loadRows(rowsPage, validationFilter, processingFilter);
  }, [batch?.id, loadRows, processingFilter, rowsPage, validationFilter]);

  async function handleInspectRow(rowNumber: number) {
    setLoadingInspectRow(true);
    setError(null);
    try {
      const res = await apiRequest<PaymentImportRowDetailResponseDto>(
        `/api/finance/imports/payments/batches/${batchId}/rows/${rowNumber}`,
      );
      setInspectedRow(res.row);
    } catch (err) {
      setError(formatPaymentImportApiError(err, `Unable to load details for row ${rowNumber}.`));
    } finally {
      setLoadingInspectRow(false);
    }
  }

  function openExecuteConfirmation() {
    if (!batch) return;
    const acts = getPaymentImportBatchActions(batch, currentUser, isExecuting);
    if (!acts.canExecute) return;
    setConfirmChecked(false);
    setExecuteIdempotencyKey(generateImportIdempotencyKey('execute'));
    setShowExecuteModal(true);
  }

  async function handleExecuteBatch() {
    if (!batch || !confirmChecked || executingRef.current) return;
    const acts = getPaymentImportBatchActions(batch, currentUser, isExecuting);
    if (!acts.canExecute) return;

    executingRef.current = true;
    setIsExecuting(true);
    setError(null);
    setNotice(null);

    try {
      const res = await apiRequest<PaymentImportExecuteResponseDto>(
        `/api/finance/imports/payments/batches/${batch.id}/execute`,
        {
          method: 'POST',
          body: JSON.stringify({
            confirmExecution: true,
            expectedCsvSha256: batch.csvSha256,
            idempotencyKey: executeIdempotencyKey || generateImportIdempotencyKey('execute'),
          }),
        },
      );
      setBatch(res.batch);
      setResultSummary(res.resultSummary);
      setRows(res.rows.slice(0, ROWS_PAGE_SIZE));
      setRowsPage(1);
      setValidationFilter('');
      setProcessingFilter('');
      setRowsPagination({
        page: 1,
        pageSize: ROWS_PAGE_SIZE,
        total: res.rows.length,
        totalPages: Math.max(1, Math.ceil(res.rows.length / ROWS_PAGE_SIZE)),
      });
      setShowExecuteModal(false);
      setConfirmChecked(false);
      onBatchChanged(res.batch);

      if (res.batch.status === 'executed') {
        setNotice(
          res.alreadyExecuted
            ? `Batch ${res.batch.batchNumber} was already executed previously (${res.committedCount} payment(s) committed).`
            : `Batch ${res.batch.batchNumber} executed successfully: ${res.committedCount} payment(s) posted and receipted atomically.`,
        );
      }
    } catch (err) {
      setShowExecuteModal(false);
      setConfirmChecked(false);
      setError(
        formatPaymentImportApiError(
          err,
          'Execution failed. All financial writes were rolled back atomically.',
        ),
      );
      // Always refresh authoritative state after failure or HTTP 409 conflict.
      try {
        const latest = await apiRequest<PaymentImportResultsResponseDto>(
          `/api/finance/imports/payments/batches/${batch.id}/results`,
        );
        setBatch(latest.batch);
        setResultSummary(latest.resultSummary);
        onBatchChanged(latest.batch);
        await loadRows(1, '', '');
      } catch {
        // Keep the primary execution error visible.
      }
    } finally {
      executingRef.current = false;
      setIsExecuting(false);
    }
  }

  async function handleCancelBatch(e: React.FormEvent) {
    e.preventDefault();
    if (!batch || cancellingRef.current) return;
    const trimmed = cancelReason.trim();
    if (trimmed.length < 3) {
      setError('Provide a cancellation reason (minimum 3 characters).');
      return;
    }

    cancellingRef.current = true;
    setIsCancelling(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<PaymentImportCancelResponseDto>(
        `/api/finance/imports/payments/batches/${batch.id}/cancel`,
        {
          method: 'POST',
          body: JSON.stringify({ reason: trimmed }),
        },
      );
      setBatch(res.batch);
      setShowCancelModal(false);
      setCancelReason('');
      onBatchChanged(res.batch);
      await loadRows(rowsPage, validationFilter, processingFilter);
      setNotice(`Batch ${res.batch.batchNumber} has been cancelled. No payments were processed.`);
    } catch (err) {
      setShowCancelModal(false);
      setError(formatPaymentImportApiError(err, 'Unable to cancel this payment import batch.'));
      await refreshResults();
    } finally {
      cancellingRef.current = false;
      setIsCancelling(false);
    }
  }

  if (loadingDetail && !batch) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-10 text-center text-sm text-slate-500 flex items-center justify-center gap-2">
        <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />
        Loading payment import batch details...
      </div>
    );
  }

  if (!batch) {
    return (
      <div className="space-y-4">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 hover:text-indigo-700"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to batch history
        </button>
        <div className="p-4 bg-rose-50 border border-rose-200 rounded-lg text-sm text-rose-800">
          {error || 'Payment import batch could not be loaded.'}
        </div>
      </div>
    );
  }

  const actions = getPaymentImportBatchActions(batch, currentUser, isExecuting);
  const committedCount =
    batch.status === 'executed'
      ? (resultSummary?.committedCount ??
        (typeof batch.processingSummary?.executedPaymentCount === 'number'
          ? batch.processingSummary.executedPaymentCount
          : batch.validRows))
      : 0;
  const rolledBackCount = resultSummary?.rolledBackCount ?? 0;

  return (
    <div className="space-y-5">
      {/* Header & Actions */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-indigo-700"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Back to batch history
          </button>
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-lg font-semibold text-slate-900 font-mono">
              {batch.batchNumber}
            </h2>
            <span
              className={`inline-flex items-center px-2.5 py-0.5 text-xs font-medium rounded border ${getPaymentImportStatusBadgeClass(
                batch.status,
                isExecuting,
              )}`}
            >
              {mapPaymentImportStatusLabel(batch.status, isExecuting)}
            </span>
          </div>
          <p className="text-xs text-slate-600 flex items-center gap-1.5">
            <FileSpreadsheet className="w-3.5 h-3.5 text-slate-400" />
            <span className="font-medium text-slate-800">{batch.originalFilename}</span>
            <span className="text-slate-400">·</span>
            <span>SHA-256: <span className="font-mono">{batch.csvSha256.slice(0, 12)}…</span></span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void refreshResults()}
            disabled={!actions.canRefresh || loadingDetail}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingDetail ? 'animate-spin' : ''}`} />
            Refresh results
          </button>
          {actions.canCancel && (
            <button
              type="button"
              onClick={() => {
                setCancelReason('');
                setShowCancelModal(true);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-rose-700 bg-white border border-rose-300 rounded-md hover:bg-rose-50"
            >
              <Ban className="w-3.5 h-3.5" />
              Cancel batch
            </button>
          )}
          {actions.canExecute && (
            <button
              type="button"
              onClick={openExecuteConfirmation}
              disabled={isExecuting}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-md disabled:opacity-50"
            >
              {isExecuting ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Play className="w-3.5 h-3.5" />
              )}
              {isExecuting ? 'Processing...' : 'Confirm & execute import'}
            </button>
          )}
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="p-3.5 bg-rose-50 border border-rose-200 rounded-lg text-xs text-rose-800 flex items-start gap-2.5"
        >
          <XCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
          <div className="space-y-0.5">
            <p className="font-semibold">Action could not be completed</p>
            <p>{error}</p>
          </div>
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-lg text-xs text-emerald-800 flex items-start gap-2.5"
        >
          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
          <p>{notice}</p>
        </div>
      )}

      {/* Status & All-or-Nothing Policy Banners */}
      {batch.status === 'failed' && (
        <div className="p-4 bg-rose-50 border border-rose-200 rounded-lg text-xs text-rose-900 space-y-1">
          <p className="font-semibold flex items-center gap-1.5">
            <ShieldAlert className="w-4 h-4 text-rose-600" />
            Transaction rolled back — no payments were committed
          </p>
          <p>
            {batch.failureReason ||
              'Server-side revalidation or payment processing failed. Under the all-or-nothing policy, the entire transaction rolled back and zero payments were posted.'}
          </p>
        </div>
      )}

      {batch.status === 'cancelled' && (
        <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-700 space-y-1">
          <p className="font-semibold text-slate-900">Batch cancelled before execution</p>
          <p>{batch.failureReason || 'This batch was cancelled without processing any payments.'}</p>
        </div>
      )}

      {batch.status === 'blocked' && (
        <div className="p-4 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-900 space-y-2">
          <p className="font-semibold flex items-center gap-1.5">
            <AlertTriangle className="w-4 h-4 text-amber-600" />
            Execution blocked — invalid or duplicate rows detected
          </p>
          <p>{ALL_OR_NOTHING_WARNING}</p>
          {batch.blockers.length > 0 && (
            <ul className="list-disc list-inside space-y-0.5 text-amber-800">
              {batch.blockers.map((blocker, idx) => (
                <li key={idx}>{blocker}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {batch.status === 'previewed' && (
        <div className="p-4 bg-indigo-50/70 border border-indigo-200 rounded-lg text-xs text-indigo-900 flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-indigo-600" />
          <div className="space-y-1">
            <p className="font-semibold">Dry-run validation passed — awaiting explicit confirmation</p>
            <p>{ALL_OR_NOTHING_WARNING}</p>
            {!actions.canExecute && actions.executeBlockReason && (
              <p className="text-indigo-700 font-medium">{actions.executeBlockReason}</p>
            )}
          </div>
        </div>
      )}

      {/* Summary Counts Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
        <div className="bg-white border border-slate-200 rounded-lg p-3">
          <p className="text-[11px] text-slate-500">Total rows</p>
          <p className="text-lg font-mono font-semibold tabular-nums text-slate-900 mt-0.5">
            {batch.totalRows}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-3">
          <p className="text-[11px] text-slate-500">Valid rows</p>
          <p className="text-lg font-mono font-semibold tabular-nums text-emerald-700 mt-0.5">
            {batch.validRows}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-3">
          <p className="text-[11px] text-slate-500">Invalid rows</p>
          <p
            className={`text-lg font-mono font-semibold tabular-nums mt-0.5 ${
              batch.invalidRows > 0 ? 'text-rose-700' : 'text-slate-900'
            }`}
          >
            {batch.invalidRows}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-3">
          <p className="text-[11px] text-slate-500">Duplicate rows</p>
          <p
            className={`text-lg font-mono font-semibold tabular-nums mt-0.5 ${
              batch.duplicateRows > 0 ? 'text-amber-700' : 'text-slate-900'
            }`}
          >
            {batch.duplicateRows}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-3">
          <p className="text-[11px] text-slate-500">Processed payments</p>
          <p className="text-lg font-mono font-semibold tabular-nums text-indigo-700 mt-0.5">
            {committedCount}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-3">
          <p className="text-[11px] text-slate-500">Rolled back</p>
          <p
            className={`text-lg font-mono font-semibold tabular-nums mt-0.5 ${
              rolledBackCount > 0 ? 'text-rose-700' : 'text-slate-900'
            }`}
          >
            {rolledBackCount}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-3">
          <p className="text-[11px] text-slate-500">Server valid total</p>
          <p className="text-base font-mono font-semibold tabular-nums text-slate-900 mt-1 truncate">
            {money(batch.totalValidAmount)}
          </p>
        </div>
      </div>

      {/* Metadata Card */}
      <section className="bg-white border border-slate-200 rounded-lg p-4 grid grid-cols-2 md:grid-cols-4 gap-4 text-xs">
        <div>
          <p className="text-slate-500">Financial account</p>
          <p className="font-medium text-slate-900 mt-0.5">
            {batch.financialAccountCode ? `${batch.financialAccountCode} — ` : ''}
            {batch.financialAccountName || 'Account'}
          </p>
        </div>
        <div>
          <p className="text-slate-500">Import date / Fiscal period</p>
          <p className="font-mono text-slate-900 mt-0.5">
            {batch.importDate || '—'}
            {batch.fiscalPeriodCode ? ` · ${batch.fiscalPeriodCode}` : ''}
          </p>
        </div>
        <div>
          <p className="text-slate-500">Default payment method</p>
          <p className="font-medium text-slate-900 mt-0.5">
            {labelize(batch.defaultPaymentMethod)}
          </p>
        </div>
        <div>
          <p className="text-slate-500">Uploaded by</p>
          <p className="text-slate-900 mt-0.5">
            {batch.uploadedByName || '—'} · {formatDateTime(batch.uploadedAt)}
          </p>
        </div>
        {(batch.executedByName || batch.executedAt) && (
          <div>
            <p className="text-slate-500">Executed by</p>
            <p className="text-slate-900 mt-0.5">
              {batch.executedByName || '—'} · {formatDateTime(batch.executedAt)}
            </p>
          </div>
        )}
        {batch.completedAt && (
          <div>
            <p className="text-slate-500">Completed at</p>
            <p className="text-slate-900 mt-0.5">{formatDateTime(batch.completedAt)}</p>
          </div>
        )}
      </section>

      {/* Grouped Validation / Failure Error Summaries */}
      {resultSummary && resultSummary.errorSummaries.length > 0 && (
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-800">
            Validation & conflict summary ({resultSummary.errorSummaries.length} distinct issue type
            {resultSummary.errorSummaries.length === 1 ? '' : 's'})
          </div>
          <ul className="divide-y divide-slate-100 text-xs">
            {resultSummary.errorSummaries.map((item, idx) => (
              <li key={idx} className="px-4 py-2.5 flex items-start justify-between gap-4">
                <span className="text-rose-800">{item.message}</span>
                <span className="font-mono text-slate-500 shrink-0">{item.count} row(s)</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Successful Payment References (Executed Batches Only) */}
      {batch.status === 'executed' &&
        resultSummary &&
        resultSummary.successfulPaymentReferences.length > 0 && (
          <section className="bg-white border border-emerald-200 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-emerald-200 bg-emerald-50/60 flex items-center justify-between">
              <h3 className="text-xs font-semibold text-emerald-900 flex items-center gap-1.5">
                <Receipt className="w-4 h-4 text-emerald-700" />
                Posted payments & receipts ({resultSummary.successfulPaymentReferences.length})
              </h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="px-4 py-2">Row</th>
                    <th className="px-4 py-2">Receipt number</th>
                    <th className="px-4 py-2">Student code</th>
                    <th className="px-4 py-2">External ref</th>
                    <th className="px-4 py-2">Date</th>
                    <th className="px-4 py-2 text-right">Amount</th>
                    <th className="px-4 py-2 text-right">Receipt</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {resultSummary.successfulPaymentReferences.map((ref) => (
                    <tr key={`${ref.rowNumber}-${ref.paymentId}`} className="hover:bg-slate-50">
                      <td className="px-4 py-2 font-mono text-slate-500">{ref.rowNumber}</td>
                      <td className="px-4 py-2 font-mono font-medium text-slate-900">
                        {ref.receiptNumber || '—'}
                      </td>
                      <td className="px-4 py-2 font-mono text-slate-700">
                        {ref.studentCode || '—'}
                      </td>
                      <td className="px-4 py-2 font-mono text-slate-600">
                        {ref.externalReference || '—'}
                      </td>
                      <td className="px-4 py-2 font-mono text-slate-600">
                        {ref.paymentDate || '—'}
                      </td>
                      <td className="px-4 py-2 text-right font-mono tabular-nums text-slate-900">
                        {ref.amount ? money(ref.amount) : '—'}
                      </td>
                      <td className="px-4 py-2 text-right">
                        <button
                          type="button"
                          onClick={() => onOpenReceipts(ref.paymentId)}
                          className="inline-flex items-center gap-1 text-xs font-medium text-indigo-700 hover:text-indigo-900"
                        >
                          <Receipt className="w-3.5 h-3.5" />
                          Open receipt
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

      {/* Paginated & Filterable Row Table */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">Import rows</h3>
            <p className="text-xs text-slate-500">
              All rows are retained for inspection; invalid and duplicate rows are never silently dropped.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter rows by validation status"
              value={validationFilter}
              onChange={(e) => {
                setValidationFilter(e.target.value as '' | PaymentImportRowValidationStatusDto);
                setRowsPage(1);
              }}
              className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
            >
              <option value="">All validation statuses</option>
              <option value="valid">Valid</option>
              <option value="invalid">Invalid</option>
              <option value="duplicate">Duplicate</option>
            </select>
            <select
              aria-label="Filter rows by processing status"
              value={processingFilter}
              onChange={(e) => {
                setProcessingFilter(e.target.value as '' | PaymentImportRowProcessingStatusDto);
                setRowsPage(1);
              }}
              className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
            >
              <option value="">All processing statuses</option>
              <option value="pending">Pending</option>
              <option value="committed">Committed</option>
              <option value="rolled_back">Rolled back</option>
              <option value="skipped_blocked">Skipped / Blocked</option>
            </select>
          </div>
        </div>

        {loadingRows ? (
          <div className="p-8 text-center text-xs text-slate-500 flex items-center justify-center gap-2">
            <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />
            Loading rows...
          </div>
        ) : rows.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No rows match the selected filters.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="px-4 py-2.5">Row</th>
                  <th className="px-4 py-2.5">Student identifier</th>
                  <th className="px-4 py-2.5">Resolved student</th>
                  <th className="px-4 py-2.5 text-right">Amount</th>
                  <th className="px-4 py-2.5">Date</th>
                  <th className="px-4 py-2.5">External ref</th>
                  <th className="px-4 py-2.5">Validation</th>
                  <th className="px-4 py-2.5">Processing</th>
                  <th className="px-4 py-2.5">Errors / Details</th>
                  <th className="px-4 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {rows.map((row) => (
                  <tr
                    key={row.id || row.rowNumber}
                    className={
                      row.validationStatus === 'invalid'
                        ? 'bg-rose-50/30'
                        : row.validationStatus === 'duplicate'
                          ? 'bg-amber-50/30'
                          : 'hover:bg-slate-50'
                    }
                  >
                    <td className="px-4 py-2.5 font-mono text-slate-500">{row.rowNumber}</td>
                    <td className="px-4 py-2.5 font-mono text-slate-800">
                      {row.studentIdentifier || '—'}
                    </td>
                    <td className="px-4 py-2.5 text-slate-900">
                      {row.resolvedStudentName ? (
                        <div>
                          <p className="font-medium">{row.resolvedStudentName}</p>
                          {row.resolvedStudentCode && (
                            <p className="text-[11px] font-mono text-slate-500">
                              {row.resolvedStudentCode}
                            </p>
                          )}
                        </div>
                      ) : (
                        <span className="text-slate-400">Unresolved</span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-900">
                      {row.paymentAmount ? money(row.paymentAmount) : '—'}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-slate-700 whitespace-nowrap">
                      {row.paymentDate || '—'}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-slate-600">
                      {row.externalReference || '—'}
                    </td>
                    <td className="px-4 py-2.5">
                      <span
                        className={`inline-flex px-2 py-0.5 rounded border text-[11px] font-medium ${getRowValidationBadgeClass(
                          row.validationStatus,
                        )}`}
                      >
                        {mapRowValidationLabel(row.validationStatus)}
                      </span>
                    </td>
                    <td className="px-4 py-2.5">
                      <span
                        className={`inline-flex px-2 py-0.5 rounded border text-[11px] font-medium whitespace-nowrap ${getRowProcessingBadgeClass(
                          row.processingStatus,
                        )}`}
                      >
                        {mapRowProcessingLabel(row.processingStatus)}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 max-w-xs">
                      {row.validationErrors.length > 0 ? (
                        <ul className="space-y-0.5 text-rose-700">
                          {row.validationErrors.map((errMsg, idx) => (
                            <li key={idx}>{errMsg}</li>
                          ))}
                        </ul>
                      ) : row.receiptNumber ? (
                        <span className="font-mono text-emerald-700">{row.receiptNumber}</span>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right whitespace-nowrap space-x-2">
                      {row.paymentId && batch.status === 'executed' && (
                        <button
                          type="button"
                          onClick={() => onOpenReceipts(row.paymentId!)}
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 hover:text-emerald-900"
                        >
                          <Receipt className="w-3 h-3" />
                          Receipt
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleInspectRow(row.rowNumber)}
                        disabled={loadingInspectRow}
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-700 hover:text-indigo-900"
                      >
                        <Eye className="w-3 h-3" />
                        Inspect
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {rowsPagination.totalPages > 1 && (
          <div className="px-4 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
            <span>
              Page {rowsPagination.page} of {rowsPagination.totalPages} ({rowsPagination.total} row
              {rowsPagination.total === 1 ? '' : 's'})
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={rowsPagination.page <= 1 || loadingRows}
                onClick={() => setRowsPage((p) => Math.max(1, p - 1))}
                className="px-2.5 py-1 border border-slate-300 rounded hover:bg-slate-50 disabled:opacity-50"
              >
                Previous
              </button>
              <button
                type="button"
                disabled={rowsPagination.page >= rowsPagination.totalPages || loadingRows}
                onClick={() => setRowsPage((p) => p + 1)}
                className="px-2.5 py-1 border border-slate-300 rounded hover:bg-slate-50 disabled:opacity-50"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </section>

      {/* All-or-Nothing Execution Confirmation Modal */}
      {showExecuteModal && actions.canExecute && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="execute-import-modal-title"
        >
          <div className="bg-white border border-slate-200 rounded-lg p-6 w-full max-w-lg space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 id="execute-import-modal-title" className="text-base font-semibold text-slate-900">
                  Confirm payment import execution
                </h3>
                <p className="text-xs text-slate-500 mt-0.5 font-mono">{batch.batchNumber}</p>
              </div>
              <button
                type="button"
                aria-label="Close confirmation dialog"
                onClick={() => {
                  if (!isExecuting) setShowExecuteModal(false);
                }}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-md text-xs text-amber-900 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
              <p className="font-medium">{ALL_OR_NOTHING_WARNING}</p>
            </div>

            <dl className="grid grid-cols-2 gap-3 text-xs bg-slate-50 border border-slate-200 rounded-md p-3.5">
              <div>
                <dt className="text-slate-500">Financial account</dt>
                <dd className="font-medium text-slate-900 mt-0.5">
                  {batch.financialAccountCode ? `${batch.financialAccountCode} — ` : ''}
                  {batch.financialAccountName || 'Account'}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Expected payment count</dt>
                <dd className="font-mono font-semibold text-slate-900 mt-0.5">{batch.validRows}</dd>
              </div>
              <div>
                <dt className="text-slate-500">Total / Valid rows</dt>
                <dd className="font-mono text-slate-900 mt-0.5">
                  {batch.totalRows} / {batch.validRows}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Invalid / Duplicate rows</dt>
                <dd className="font-mono text-emerald-700 mt-0.5">
                  {batch.invalidRows} / {batch.duplicateRows}
                </dd>
              </div>
              <div className="col-span-2">
                <dt className="text-slate-500">Server-validated import total</dt>
                <dd className="font-mono font-semibold text-slate-900 mt-0.5">
                  {money(batch.totalValidAmount)}
                </dd>
              </div>
            </dl>

            <label className="flex items-start gap-2.5 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={confirmChecked}
                onChange={(e) => setConfirmChecked(e.target.checked)}
                className="mt-0.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
              />
              <span>
                I have reviewed the dry-run preview and understand this will atomically post{' '}
                <strong>{batch.validRows}</strong> payment(s), generate receipts, and update the
                general ledger—or roll back entirely if any row fails.
              </span>
            </label>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={isExecuting}
                onClick={() => setShowExecuteModal(false)}
                className="px-3 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!confirmChecked || isExecuting}
                onClick={() => void handleExecuteBatch()}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-md disabled:opacity-50"
              >
                {isExecuting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {isExecuting ? 'Executing transaction...' : 'Execute import'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Cancel Batch Modal */}
      {showCancelModal && actions.canCancel && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="cancel-import-modal-title"
        >
          <form
            onSubmit={(e) => void handleCancelBatch(e)}
            className="bg-white border border-slate-200 rounded-lg p-6 w-full max-w-md space-y-4"
          >
            <h3 id="cancel-import-modal-title" className="text-base font-semibold text-slate-900">
              Cancel import batch {batch.batchNumber}
            </h3>
            <p className="text-xs text-slate-600">
              No payments have been posted for this batch. Cancelling records a permanent audit entry
              and prevents future execution of this batch.
            </p>
            <div>
              <label
                htmlFor="import-cancel-reason"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Cancellation reason
              </label>
              <textarea
                id="import-cancel-reason"
                required
                minLength={3}
                maxLength={400}
                rows={3}
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder="Explain why this batch is being cancelled..."
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={isCancelling}
                onClick={() => setShowCancelModal(false)}
                className="px-3 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50"
              >
                Keep batch
              </button>
              <button
                type="submit"
                disabled={isCancelling || cancelReason.trim().length < 3}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-rose-700 hover:bg-rose-800 rounded-md disabled:opacity-50"
              >
                {isCancelling && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Confirm cancellation
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Single Row Detail Modal */}
      {inspectedRow && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="inspect-row-modal-title"
        >
          <div className="bg-white border border-slate-200 rounded-lg p-6 w-full max-w-lg max-h-[90vh] overflow-y-auto space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 id="inspect-row-modal-title" className="text-base font-semibold text-slate-900">
                  CSV row {inspectedRow.rowNumber} details
                </h3>
                <p className="text-xs text-slate-500 mt-0.5 font-mono">{batch.batchNumber}</p>
              </div>
              <button
                type="button"
                aria-label="Close row details"
                onClick={() => setInspectedRow(null)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex flex-wrap gap-2">
              <span
                className={`inline-flex px-2 py-0.5 rounded border text-xs font-medium ${getRowValidationBadgeClass(
                  inspectedRow.validationStatus,
                )}`}
              >
                Validation: {mapRowValidationLabel(inspectedRow.validationStatus)}
              </span>
              <span
                className={`inline-flex px-2 py-0.5 rounded border text-xs font-medium ${getRowProcessingBadgeClass(
                  inspectedRow.processingStatus,
                )}`}
              >
                Processing: {mapRowProcessingLabel(inspectedRow.processingStatus)}
              </span>
            </div>

            <dl className="grid grid-cols-2 gap-3 text-xs bg-slate-50 border border-slate-200 rounded-md p-3.5">
              <div>
                <dt className="text-slate-500">Student identifier</dt>
                <dd className="font-mono text-slate-900 mt-0.5">
                  {inspectedRow.studentIdentifier || '—'}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Resolved student</dt>
                <dd className="text-slate-900 mt-0.5">
                  {inspectedRow.resolvedStudentName
                    ? `${inspectedRow.resolvedStudentName}${
                        inspectedRow.resolvedStudentCode ? ` (${inspectedRow.resolvedStudentCode})` : ''
                      }`
                    : 'Unresolved'}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Amount</dt>
                <dd className="font-mono text-slate-900 mt-0.5">
                  {inspectedRow.paymentAmount ? money(inspectedRow.paymentAmount) : '—'}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Payment date</dt>
                <dd className="font-mono text-slate-900 mt-0.5">
                  {inspectedRow.paymentDate || '—'}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Method</dt>
                <dd className="text-slate-900 mt-0.5">
                  {inspectedRow.paymentMethod ? labelize(inspectedRow.paymentMethod) : '—'}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">External reference</dt>
                <dd className="font-mono text-slate-900 mt-0.5">
                  {inspectedRow.externalReference || '—'}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Payer name / relation</dt>
                <dd className="text-slate-900 mt-0.5">
                  {inspectedRow.payerName || '—'}
                  {inspectedRow.payerRelation ? ` (${inspectedRow.payerRelation})` : ''}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Receipt number</dt>
                <dd className="font-mono text-slate-900 mt-0.5">
                  {inspectedRow.receiptNumber || '—'}
                </dd>
              </div>
              {inspectedRow.notes && (
                <div className="col-span-2">
                  <dt className="text-slate-500">Notes</dt>
                  <dd className="text-slate-900 mt-0.5">{inspectedRow.notes}</dd>
                </div>
              )}
            </dl>

            {inspectedRow.validationErrors.length > 0 && (
              <div className="p-3 bg-rose-50 border border-rose-200 rounded-md text-xs text-rose-800 space-y-1">
                <p className="font-semibold">Validation errors</p>
                <ul className="list-disc list-inside space-y-0.5">
                  {inspectedRow.validationErrors.map((msg, idx) => (
                    <li key={idx}>{msg}</li>
                  ))}
                </ul>
              </div>
            )}

            {Object.keys(inspectedRow.rawData).length > 0 && (
              <div className="space-y-1.5">
                <p className="text-xs font-semibold text-slate-700">Raw CSV values</p>
                <dl className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px] bg-white border border-slate-200 rounded-md p-3">
                  {Object.entries(inspectedRow.rawData).map(([k, v]) => (
                    <div key={k}>
                      <dt className="text-slate-500 font-mono">{k}</dt>
                      <dd className="text-slate-900 break-words">{v || '—'}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              {inspectedRow.paymentId && batch.status === 'executed' && (
                <button
                  type="button"
                  onClick={() => {
                    const pid = inspectedRow.paymentId!;
                    setInspectedRow(null);
                    onOpenReceipts(pid);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-indigo-600 hover:bg-indigo-700 rounded-md"
                >
                  <Receipt className="w-3.5 h-3.5" />
                  Open receipt
                </button>
              )}
              <button
                type="button"
                onClick={() => setInspectedRow(null)}
                className="px-3 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
