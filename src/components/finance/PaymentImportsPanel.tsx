import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Eye,
  FileSpreadsheet,
  Loader2,
  RefreshCw,
  Search,
  ShieldAlert,
  Upload,
  XCircle,
} from 'lucide-react';
import type { AuthenticatedUser } from '../../../shared/schemas/auth.ts';
import { PAYMENT_METHODS, type PaymentMethod } from '../../../shared/schemas/finance.ts';
import { apiRequest } from '../../lib/api.ts';
import { can } from '../../lib/permissions.ts';
import { formatFileSize } from './stage6dHelpers.ts';
import {
  ALL_OR_NOTHING_WARNING,
  computeLoadedImportDashboardStats,
  filterImportBatchesClientSide,
  formatPaymentImportApiError,
  generateImportIdempotencyKey,
  getPaymentImportStatusBadgeClass,
  getProcessedPaymentCountForBatch,
  hasStage6fPermissionUi,
  mapPaymentImportStatusLabel,
  PAYMENT_IMPORT_MAX_CSV_BYTES,
  readFileAsBase64,
  validatePaymentImportCsvFileMeta,
} from './stage6fHelpers.ts';
import { PaymentImportDetailPanel } from './PaymentImportDetailPanel.tsx';
import {
  labelize,
  type FinancialAccountItem,
  type PaymentImportBatchDto,
  type PaymentImportBatchListResponseDto,
  type PaymentImportBatchStatusDto,
  type PaymentImportPaginationDto,
  type PaymentImportPreviewResponseDto,
  type PaymentImportRowDto,
} from './types.ts';

interface PaymentImportsPanelProps {
  currentUser: AuthenticatedUser;
  today: string;
  money: (val: number | string) => string;
  onOpenReceipts: (paymentId: string) => void;
}

const HISTORY_PAGE_SIZE = 25;

function formatShortDateTime(ts: string | null | undefined): string {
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

export function PaymentImportsPanel({
  currentUser,
  today,
  money,
  onOpenReceipts,
}: PaymentImportsPanelProps) {
  const canReadImports = hasStage6fPermissionUi(currentUser, 'finance.imports.read');
  const canCreateImports = hasStage6fPermissionUi(currentUser, 'finance.imports.create');
  const canReadAccounts =
    currentUser.role !== 'student' &&
    currentUser.role !== 'parent' &&
    can(currentUser, 'finance.accounts.read');

  const [batches, setBatches] = useState<PaymentImportBatchDto[]>([]);
  const [pagination, setPagination] = useState<PaymentImportPaginationDto>({
    page: 1,
    pageSize: HISTORY_PAGE_SIZE,
    total: 0,
    totalPages: 1,
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Filters
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<'' | PaymentImportBatchStatusDto>('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [page, setPage] = useState(1);

  // Detail / preview state
  const [selectedBatchId, setSelectedBatchId] = useState<string | null>(null);
  const [previewSeed, setPreviewSeed] = useState<{
    batch: PaymentImportBatchDto;
    rows: PaymentImportRowDto[];
  } | null>(null);

  // Upload form state
  const [showUploadForm, setShowUploadForm] = useState(false);
  const [accounts, setAccounts] = useState<FinancialAccountItem[]>([]);
  const [accountsLoaded, setAccountsLoaded] = useState(false);
  const [accountsError, setAccountsError] = useState<string | null>(null);

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [financialAccountId, setFinancialAccountId] = useState('');
  const [importDate, setImportDate] = useState(today);
  const [defaultPaymentMethod, setDefaultPaymentMethod] =
    useState<PaymentMethod>('bank_transfer');
  const [uploadProgress, setUploadProgress] = useState<number>(0);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const uploadingRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadBatches = useCallback(async () => {
    if (!canReadImports) return;
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      params.set('page', String(page));
      params.set('pageSize', String(HISTORY_PAGE_SIZE));
      if (statusFilter) params.set('status', statusFilter);
      if (fromDate) params.set('from', fromDate);
      if (toDate) params.set('to', toDate);

      const res = await apiRequest<PaymentImportBatchListResponseDto>(
        `/api/finance/imports/payments/batches?${params.toString()}`,
      );
      setBatches(res.items);
      setPagination(res.pagination);
    } catch (err) {
      setError(formatPaymentImportApiError(err, 'Unable to load payment import batches.'));
    } finally {
      setLoading(false);
    }
  }, [canReadImports, fromDate, page, statusFilter, toDate]);

  const loadAccounts = useCallback(async () => {
    if (!canCreateImports || !canReadAccounts) {
      setAccountsLoaded(true);
      return;
    }
    setAccountsError(null);
    try {
      const res = await apiRequest<{ items: FinancialAccountItem[] }>('/api/finance/accounts');
      const active = (res.items ?? []).filter((a) => a.status === 'active');
      setAccounts(active);
      setFinancialAccountId((prev) => prev || active[0]?.id || '');
    } catch (err) {
      setAccountsError(formatPaymentImportApiError(err, 'Unable to load active financial accounts.'));
    } finally {
      setAccountsLoaded(true);
    }
  }, [canCreateImports, canReadAccounts]);

  useEffect(() => {
    void loadBatches();
  }, [loadBatches]);

  useEffect(() => {
    if (showUploadForm && !accountsLoaded) {
      void loadAccounts();
    }
  }, [accountsLoaded, loadAccounts, showUploadForm]);

  const stats = useMemo(
    () => computeLoadedImportDashboardStats(batches, pagination.total),
    [batches, pagination.total],
  );

  const visibleBatches = useMemo(
    () => filterImportBatchesClientSide(batches, searchTerm),
    [batches, searchTerm],
  );

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    setUploadError(null);
    setFileError(null);
    setUploadProgress(0);
    const file = e.target.files?.[0] ?? null;
    if (!file) {
      setSelectedFile(null);
      return;
    }
    const validation = validatePaymentImportCsvFileMeta({
      name: file.name,
      size: file.size,
      type: file.type,
    });
    if (!validation.valid) {
      setSelectedFile(null);
      setFileError(validation.error);
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    setSelectedFile(file);
  }

  async function handleUploadPreview(e: React.FormEvent) {
    e.preventDefault();
    if (!canCreateImports || uploadingRef.current) return;

    const validation = validatePaymentImportCsvFileMeta(
      selectedFile
        ? { name: selectedFile.name, size: selectedFile.size, type: selectedFile.type }
        : null,
    );
    if (!validation.valid || !selectedFile) {
      setFileError(validation.error || 'Select a valid CSV file to upload.');
      return;
    }
    if (!financialAccountId) {
      setUploadError('Select an active financial account for this payment import.');
      return;
    }
    if (!importDate) {
      setUploadError('Select an import date.');
      return;
    }

    uploadingRef.current = true;
    setIsUploading(true);
    setUploadError(null);
    setUploadProgress(5);

    try {
      const contentBase64 = await readFileAsBase64(selectedFile, (pct) => {
        setUploadProgress(Math.min(70, Math.round(pct * 0.7)));
      });
      setUploadProgress(80);
      const res = await apiRequest<PaymentImportPreviewResponseDto>(
        '/api/finance/imports/payments/preview',
        {
          method: 'POST',
          body: JSON.stringify({
            originalFilename: selectedFile.name.trim(),
            contentBase64,
            financialAccountId,
            importDate,
            defaultPaymentMethod,
            idempotencyKey: generateImportIdempotencyKey('preview'),
          }),
        },
      );
      setUploadProgress(100);
      setPreviewSeed({ batch: res.batch, rows: res.rows });
      setSelectedBatchId(res.batch.id);
      setShowUploadForm(false);
      setSelectedFile(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      setBatches((prev) => {
        const filtered = prev.filter((b) => b.id !== res.batch.id);
        return [res.batch, ...filtered];
      });
      if (!res.alreadyExisted) {
        setPagination((prev) => ({ ...prev, total: prev.total + 1 }));
      }
    } catch (err) {
      setUploadProgress(0);
      setUploadError(
        formatPaymentImportApiError(
          err,
          'Unable to upload and validate the CSV file. Check the file format and try again.',
        ),
      );
    } finally {
      uploadingRef.current = false;
      setIsUploading(false);
    }
  }

  const handleBatchChanged = useCallback((updated: PaymentImportBatchDto) => {
    setBatches((prev) => {
      const exists = prev.some((b) => b.id === updated.id);
      if (!exists) return [updated, ...prev];
      return prev.map((b) => (b.id === updated.id ? updated : b));
    });
  }, []);

  if (!canReadImports) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-8 text-center space-y-2">
        <ShieldAlert className="w-8 h-8 text-slate-400 mx-auto" />
        <h2 className="text-sm font-semibold text-slate-900">Access restricted</h2>
        <p className="text-xs text-slate-600 max-w-md mx-auto">
          You do not have permission (<span className="font-mono">finance.imports.read</span>) to
          view or manage CSV payment imports.
        </p>
      </div>
    );
  }

  if (selectedBatchId) {
    const seed = previewSeed?.batch.id === selectedBatchId ? previewSeed : null;
    return (
      <PaymentImportDetailPanel
        currentUser={currentUser}
        batchId={selectedBatchId}
        initialBatch={seed?.batch ?? batches.find((b) => b.id === selectedBatchId) ?? null}
        initialRows={seed?.rows ?? null}
        money={money}
        onBack={() => {
          setSelectedBatchId(null);
          setPreviewSeed(null);
          void loadBatches();
        }}
        onBatchChanged={handleBatchChanged}
        onOpenReceipts={onOpenReceipts}
      />
    );
  }

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Payment imports (CSV)</h2>
          <p className="text-xs text-slate-600 mt-0.5">
            Dry-run validate CSV payment statements, inspect invalid or duplicate rows, and execute
            all-or-nothing batches backed by atomic receipts and GL posting.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadBatches()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          {canCreateImports && (
            <button
              type="button"
              onClick={() => {
                setShowUploadForm((prev) => !prev);
                setUploadError(null);
                setFileError(null);
                setUploadProgress(0);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-md"
            >
              <Upload className="w-3.5 h-3.5" />
              {showUploadForm ? 'Hide upload form' : 'Upload CSV'}
            </button>
          )}
        </div>
      </div>

      {/* API-backed Dashboard Metrics */}
      <div className="space-y-1.5">
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3">
          <div className="bg-white border border-slate-200 rounded-lg p-3">
            <p className="text-[11px] text-slate-500">Total batches</p>
            <p className="text-lg font-mono font-semibold tabular-nums text-slate-900 mt-0.5">
              {loading && batches.length === 0 ? '—' : stats.totalBatches}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-3">
            <p className="text-[11px] text-slate-500">Blocked / Draft</p>
            <p className="text-lg font-mono font-semibold tabular-nums text-amber-700 mt-0.5">
              {loading && batches.length === 0 ? '—' : stats.blockedCount}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-3">
            <p className="text-[11px] text-slate-500">Ready to confirm</p>
            <p className="text-lg font-mono font-semibold tabular-nums text-indigo-700 mt-0.5">
              {loading && batches.length === 0 ? '—' : stats.readyForConfirmationCount}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-3">
            <p className="text-[11px] text-slate-500">Completed</p>
            <p className="text-lg font-mono font-semibold tabular-nums text-emerald-700 mt-0.5">
              {loading && batches.length === 0 ? '—' : stats.completedCount}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-3">
            <p className="text-[11px] text-slate-500">Failed</p>
            <p className="text-lg font-mono font-semibold tabular-nums text-rose-700 mt-0.5">
              {loading && batches.length === 0 ? '—' : stats.failedCount}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-3">
            <p className="text-[11px] text-slate-500">Imported rows</p>
            <p className="text-lg font-mono font-semibold tabular-nums text-slate-900 mt-0.5">
              {loading && batches.length === 0 ? '—' : stats.totalLoadedRows}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-3">
            <p className="text-[11px] text-slate-500">Processed payments</p>
            <p className="text-lg font-mono font-semibold tabular-nums text-emerald-700 mt-0.5">
              {loading && batches.length === 0 ? '—' : stats.processedPaymentsCount}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-3">
            <p className="text-[11px] text-slate-500">Invalid / Duplicate</p>
            <p className="text-lg font-mono font-semibold tabular-nums text-amber-700 mt-0.5">
              {loading && batches.length === 0 ? '—' : stats.invalidOrDuplicateRowsCount}
            </p>
          </div>
        </div>
        {stats.isPartialView && (
          <p className="text-[11px] text-slate-500">
            Status and row breakdowns reflect the {stats.loadedBatchCount} batch(es) on the current
            page out of {stats.totalBatches} total matching batches.
          </p>
        )}
      </div>

      {/* CSV Upload & Dry-Run Preview Form */}
      {showUploadForm && canCreateImports && (
        <section className="bg-white border border-indigo-200 rounded-lg p-5 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
                <FileSpreadsheet className="w-4 h-4 text-indigo-600" />
                Upload CSV for dry-run preview
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                CSV only (.csv), maximum {formatFileSize(PAYMENT_IMPORT_MAX_CSV_BYTES)}. Excel files
                (.xlsx/.xls) are not supported. No payments are posted during preview.
              </p>
            </div>
          </div>

          <div className="p-3 bg-indigo-50/70 border border-indigo-200 rounded-md text-xs text-indigo-900 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-indigo-600" />
            <p>{ALL_OR_NOTHING_WARNING}</p>
          </div>

          {!canReadAccounts && (
            <div className="p-3 bg-amber-50 border border-amber-200 rounded-md text-xs text-amber-900">
              Loading active financial accounts requires <span className="font-mono">finance.accounts.read</span>.
              Ask an administrator to grant account read access before uploading a payment import CSV.
            </div>
          )}

          {accountsError && (
            <div className="p-3 bg-rose-50 border border-rose-200 rounded-md text-xs text-rose-800">
              {accountsError}
            </div>
          )}

          <form onSubmit={(e) => void handleUploadPreview(e)} className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label
                  htmlFor="import-financial-account"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Financial account
                </label>
                <select
                  id="import-financial-account"
                  required
                  value={financialAccountId}
                  onChange={(e) => setFinancialAccountId(e.target.value)}
                  disabled={!canReadAccounts || isUploading}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
                >
                  <option value="">Select active account...</option>
                  {accounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.code} — {acc.name} ({labelize(acc.accountType)})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label
                  htmlFor="import-date"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Import date
                </label>
                <input
                  id="import-date"
                  type="date"
                  required
                  value={importDate}
                  onChange={(e) => setImportDate(e.target.value)}
                  disabled={isUploading}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md font-mono"
                />
              </div>
              <div>
                <label
                  htmlFor="import-default-method"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Default payment method
                </label>
                <select
                  id="import-default-method"
                  value={defaultPaymentMethod}
                  onChange={(e) => setDefaultPaymentMethod(e.target.value as PaymentMethod)}
                  disabled={isUploading}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
                >
                  {PAYMENT_METHODS.map((m) => (
                    <option key={m} value={m}>
                      {labelize(m)}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label
                htmlFor="import-csv-file"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Payment CSV file (.csv, max 2 MB)
              </label>
              <input
                ref={fileInputRef}
                id="import-csv-file"
                type="file"
                accept=".csv,text/csv"
                onChange={handleFileChange}
                disabled={isUploading}
                className="block w-full text-xs text-slate-700 file:mr-3 file:py-2 file:px-3 file:rounded-md file:border file:border-slate-300 file:text-xs file:font-medium file:bg-slate-50 file:text-slate-700 hover:file:bg-slate-100"
              />
              {selectedFile && !fileError && (
                <p className="mt-1.5 text-xs text-emerald-700 font-medium">
                  Selected: <span className="font-mono">{selectedFile.name}</span> (
                  {formatFileSize(selectedFile.size)})
                </p>
              )}
              {fileError && (
                <p role="alert" className="mt-1.5 text-xs text-rose-700 font-medium">
                  {fileError}
                </p>
              )}
            </div>

            {isUploading && (
              <div className="space-y-1">
                <div className="flex justify-between text-[11px] text-slate-600">
                  <span>Uploading and validating CSV preview...</span>
                  <span className="font-mono">{uploadProgress}%</span>
                </div>
                <progress
                  value={uploadProgress}
                  max={100}
                  aria-label="CSV upload and validation progress"
                  className="w-full h-2 accent-indigo-600"
                />
              </div>
            )}

            {uploadError && (
              <div
                role="alert"
                className="p-3 bg-rose-50 border border-rose-200 rounded-md text-xs text-rose-800 flex items-start gap-2"
              >
                <XCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
                <span>{uploadError}</span>
              </div>
            )}

            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={isUploading}
                onClick={() => {
                  setShowUploadForm(false);
                  setUploadError(null);
                  setFileError(null);
                }}
                className="px-3 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isUploading || !selectedFile || !financialAccountId || !canReadAccounts}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-md disabled:opacity-50"
              >
                {isUploading ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Upload className="w-3.5 h-3.5" />
                )}
                {isUploading ? 'Validating preview...' : 'Upload & validate preview'}
              </button>
            </div>
          </form>
        </section>
      )}

      {/* Batch History */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-slate-900">Import batch history</h3>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                aria-label="Search loaded batches"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search loaded page..."
                className="pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-md w-44"
              />
            </div>
            <select
              aria-label="Filter by batch status"
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value as '' | PaymentImportBatchStatusDto);
                setPage(1);
              }}
              className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
            >
              <option value="">All statuses</option>
              <option value="previewed">Ready for confirmation</option>
              <option value="blocked">Blocked</option>
              <option value="executed">Completed</option>
              <option value="failed">Failed</option>
              <option value="cancelled">Cancelled</option>
            </select>
            <input
              type="date"
              aria-label="Filter from date"
              value={fromDate}
              onChange={(e) => {
                setFromDate(e.target.value);
                setPage(1);
              }}
              className="px-2 py-1.5 text-xs border border-slate-300 rounded-md font-mono"
            />
            <input
              type="date"
              aria-label="Filter to date"
              value={toDate}
              onChange={(e) => {
                setToDate(e.target.value);
                setPage(1);
              }}
              className="px-2 py-1.5 text-xs border border-slate-300 rounded-md font-mono"
            />
            {(searchTerm || statusFilter || fromDate || toDate) && (
              <button
                type="button"
                onClick={() => {
                  setSearchTerm('');
                  setStatusFilter('');
                  setFromDate('');
                  setToDate('');
                  setPage(1);
                }}
                className="text-xs text-indigo-700 hover:text-indigo-900 font-medium px-2"
              >
                Reset
              </button>
            )}
          </div>
        </div>

        {error && (
          <div className="p-4 bg-rose-50 border-b border-rose-200 text-xs text-rose-800 flex items-center justify-between gap-3">
            <span>{error}</span>
            <button
              type="button"
              onClick={() => void loadBatches()}
              className="px-2.5 py-1 bg-white border border-rose-300 rounded font-medium hover:bg-rose-50"
            >
              Retry
            </button>
          </div>
        )}

        {loading ? (
          <div className="p-10 text-center text-xs text-slate-500 flex items-center justify-center gap-2">
            <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />
            Loading payment import batches...
          </div>
        ) : visibleBatches.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <FileSpreadsheet className="w-7 h-7 text-slate-300 mx-auto" />
            <p className="text-sm font-medium text-slate-700">No payment import batches found</p>
            <p className="text-xs text-slate-500">
              {statusFilter || fromDate || toDate || searchTerm
                ? 'Try adjusting your search or filter criteria.'
                : 'Upload a CSV payment statement to run your first dry-run validation preview.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="px-4 py-2.5">Batch ref</th>
                  <th className="px-4 py-2.5">Filename</th>
                  <th className="px-4 py-2.5">Financial account</th>
                  <th className="px-4 py-2.5 text-right">Rows (T/V/I/D)</th>
                  <th className="px-4 py-2.5 text-right">Processed</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5">Uploaded by</th>
                  <th className="px-4 py-2.5">Completed</th>
                  <th className="px-4 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {visibleBatches.map((b) => (
                  <tr key={b.id} className="hover:bg-slate-50">
                    <td className="px-4 py-2.5 font-mono font-semibold text-slate-900 whitespace-nowrap">
                      {b.batchNumber}
                    </td>
                    <td className="px-4 py-2.5 text-slate-800 max-w-[200px] truncate" title={b.originalFilename}>
                      {b.originalFilename}
                    </td>
                    <td className="px-4 py-2.5 text-slate-700 whitespace-nowrap">
                      {b.financialAccountCode ? `${b.financialAccountCode} — ` : ''}
                      {b.financialAccountName || 'Account'}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                      <span className="text-slate-900">{b.totalRows}</span>
                      {' / '}
                      <span className="text-emerald-700">{b.validRows}</span>
                      {' / '}
                      <span className={b.invalidRows > 0 ? 'text-rose-700 font-semibold' : 'text-slate-500'}>
                        {b.invalidRows}
                      </span>
                      {' / '}
                      <span className={b.duplicateRows > 0 ? 'text-amber-700 font-semibold' : 'text-slate-500'}>
                        {b.duplicateRows}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-900">
                      {getProcessedPaymentCountForBatch(b)}
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      <span
                        className={`inline-flex px-2 py-0.5 rounded border text-[11px] font-medium ${getPaymentImportStatusBadgeClass(
                          b.status,
                        )}`}
                      >
                        {mapPaymentImportStatusLabel(b.status)}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-slate-600 whitespace-nowrap">
                      <div>{b.uploadedByName || '—'}</div>
                      <div className="text-[11px] text-slate-400">
                        {formatShortDateTime(b.uploadedAt)}
                      </div>
                    </td>
                    <td className="px-4 py-2.5 text-slate-600 whitespace-nowrap">
                      {formatShortDateTime(b.completedAt)}
                    </td>
                    <td className="px-4 py-2.5 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => {
                          setPreviewSeed(null);
                          setSelectedBatchId(b.id);
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-indigo-700 bg-indigo-50 hover:bg-indigo-100 rounded border border-indigo-200"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        View
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {pagination.totalPages > 1 && (
          <div className="px-4 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
            <span>
              Page {pagination.page} of {pagination.totalPages} ({pagination.total} batch
              {pagination.total === 1 ? '' : 'es'})
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={pagination.page <= 1 || loading}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="px-2.5 py-1 border border-slate-300 rounded hover:bg-slate-50 disabled:opacity-50"
              >
                Previous
              </button>
              <button
                type="button"
                disabled={pagination.page >= pagination.totalPages || loading}
                onClick={() => setPage((p) => p + 1)}
                className="px-2.5 py-1 border border-slate-300 rounded hover:bg-slate-50 disabled:opacity-50"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
