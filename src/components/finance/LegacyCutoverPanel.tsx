import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  DatabaseZap,
  Eye,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import type { AuthenticatedUser } from '../../../shared/schemas/auth.ts';
import {
  CUTOVER_BATCH_STATUSES,
  CUTOVER_TYPES,
  type CutoverBatchStatus,
  type CutoverType,
} from '../../../shared/schemas/finance.ts';
import { apiRequest } from '../../lib/api.ts';
import { LegacyCutoverDetailPanel } from './LegacyCutoverDetailPanel.tsx';
import {
  DEFAULT_CUTOVER_CURRENCY,
  EXECUTION_DISABLED_MESSAGE,
  computeCutoverDashboardStats,
  formatCutoverApiError,
  formatCutoverDateTime,
  formatCutoverMoney,
  getCutoverBatchStatusMeta,
  hasStage6gPermissionUi,
} from './stage6gHelpers.ts';
import {
  labelize,
  type CutoverBatchDto,
  type CutoverExecutionAvailabilityDto,
  type CutoverPaginationDto,
} from './types.ts';

interface LegacyCutoverPanelProps {
  currentUser: AuthenticatedUser;
  today: string;
  currencyCode?: string;
  canOpenSharedApprovals: boolean;
  onOpenSharedApprovals: () => void;
}

const PAGE_SIZE = 25;

export function LegacyCutoverPanel({
  currentUser,
  today,
  currencyCode = DEFAULT_CUTOVER_CURRENCY,
  canOpenSharedApprovals,
  onOpenSharedApprovals,
}: LegacyCutoverPanelProps) {
  const canRead = hasStage6gPermissionUi(currentUser, 'finance.cutover.read');
  const canManage = hasStage6gPermissionUi(currentUser, 'finance.cutover.manage');

  const [batches, setBatches] = useState<CutoverBatchDto[]>([]);
  const [pagination, setPagination] = useState<CutoverPaginationDto>({
    page: 1,
    pageSize: PAGE_SIZE,
    total: 0,
    totalPages: 1,
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [availability, setAvailability] = useState<CutoverExecutionAvailabilityDto | null>(null);

  // Filters
  const [statusFilter, setStatusFilter] = useState<'' | CutoverBatchStatus>('');
  const [typeFilter, setTypeFilter] = useState<'' | CutoverType>('');
  const [page, setPage] = useState(1);

  // Detail navigation
  const [selectedBatchId, setSelectedBatchId] = useState<string | null>(null);

  // New preview generation form
  const [showPreviewForm, setShowPreviewForm] = useState(false);
  const [cutoverType, setCutoverType] = useState<CutoverType>('comprehensive_dry_run');
  const [cutoverDate, setCutoverDate] = useState(today);
  const [sourcePeriodStart, setSourcePeriodStart] = useState('');
  const [sourcePeriodEnd, setSourcePeriodEnd] = useState('');
  const [creatingPreview, setCreatingPreview] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewNotice, setPreviewNotice] = useState<string | null>(null);

  const loadAvailability = useCallback(async () => {
    if (!canRead) return;
    try {
      const res = await apiRequest<CutoverExecutionAvailabilityDto>(
        '/api/finance/cutover/execution-availability',
      );
      setAvailability(res);
    } catch {
      // Fail closed in UI — never assume execution is enabled if check fails.
      setAvailability({
        executionEnabled: false,
        hasExecutePermission: false,
        infrastructureAvailable: false,
        canAttemptExecution: false,
        blockingConditions: [
          { code: 'CUTOVER_EXECUTION_DISABLED', message: EXECUTION_DISABLED_MESSAGE },
        ],
      });
    }
  }, [canRead]);

  const loadBatches = useCallback(async () => {
    if (!canRead) return;
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      qs.set('page', String(page));
      qs.set('pageSize', String(PAGE_SIZE));
      if (statusFilter) qs.set('status', statusFilter);
      if (typeFilter) qs.set('cutoverType', typeFilter);

      const res = await apiRequest<{
        items: CutoverBatchDto[];
        pagination: CutoverPaginationDto;
      }>(`/api/finance/cutover/batches?${qs.toString()}`);
      setBatches(res.items);
      setPagination(res.pagination);
    } catch (err) {
      setError(formatCutoverApiError(err, 'Unable to load legacy cutover batches.'));
    } finally {
      setLoading(false);
    }
  }, [canRead, page, statusFilter, typeFilter]);

  useEffect(() => {
    void loadAvailability();
    void loadBatches();
  }, [loadAvailability, loadBatches]);

  const stats = useMemo(
    () => computeCutoverDashboardStats(batches, currencyCode),
    [batches, currencyCode],
  );

  const handleCreatePreview = async (e: FormEvent) => {
    e.preventDefault();
    setPreviewError(null);
    setPreviewNotice(null);
    if (sourcePeriodStart && sourcePeriodEnd && sourcePeriodEnd < sourcePeriodStart) {
      setPreviewError('Source period end date must be on or after start date.');
      return;
    }
    setCreatingPreview(true);
    try {
      const res = await apiRequest<{ batch: CutoverBatchDto; alreadyExisted: boolean }>(
        '/api/finance/cutover/preview',
        {
          method: 'POST',
          body: JSON.stringify({
            cutoverType,
            cutoverDate,
            sourcePeriodStart: sourcePeriodStart || undefined,
            sourcePeriodEnd: sourcePeriodEnd || undefined,
          }),
        },
      );
      setShowPreviewForm(false);
      setPreviewNotice(
        res.alreadyExisted
          ? `Loaded existing preview batch ${res.batch.batchNumber}.`
          : `Generated read-only cutover preview batch ${res.batch.batchNumber}.`,
      );
      setSelectedBatchId(res.batch.id);
      await loadBatches();
    } catch (err) {
      setPreviewError(formatCutoverApiError(err, 'Unable to generate cutover preview.'));
    } finally {
      setCreatingPreview(false);
    }
  };

  if (!canRead) {
    return (
      <div className="bg-white border border-rose-200 rounded-lg p-6 text-sm text-rose-800">
        Access denied. Legacy Financial Cutover requires the{' '}
        <span className="font-mono">finance.cutover.read</span> permission.
      </div>
    );
  }

  if (selectedBatchId) {
    return (
      <LegacyCutoverDetailPanel
        currentUser={currentUser}
        batchId={selectedBatchId}
        currencyCode={currencyCode}
        canOpenSharedApprovals={canOpenSharedApprovals}
        onOpenSharedApprovals={onOpenSharedApprovals}
        onBack={() => setSelectedBatchId(null)}
        onBatchMutated={() => void loadBatches()}
      />
    );
  }

  return (
    <div className="space-y-6">
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-slate-900 flex items-center gap-2">
              <DatabaseZap className="h-4 w-4 text-indigo-700" aria-hidden="true" />
              Legacy Financial Cutover
            </h3>
            <p className="text-xs text-slate-600 mt-0.5">
              Controlled historical migration previews, deterministic classification, reconciliation, maker/checker approval, backup attestation, and guarded GL posting traceability.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void Promise.all([loadAvailability(), loadBatches()])}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
              Refresh
            </button>
            {canManage && (
              <button
                type="button"
                onClick={() => {
                  setPreviewError(null);
                  setShowPreviewForm((v) => !v);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-indigo-600 rounded-md hover:bg-indigo-700"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                Generate Preview
              </button>
            )}
          </div>
        </div>

        {availability && !availability.executionEnabled ? (
          <div className="p-3 text-xs text-slate-900 bg-slate-100 border border-slate-300 rounded-md flex items-center gap-2 font-medium">
            <Lock className="h-4 w-4 text-slate-600 shrink-0" aria-hidden="true" />
            <span>{EXECUTION_DISABLED_MESSAGE}</span>
          </div>
        ) : availability?.executionEnabled ? (
          <div className="p-3 text-xs text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-md flex items-center gap-2 font-medium">
            <ShieldCheck className="h-4 w-4 text-emerald-700 shrink-0" aria-hidden="true" />
            <span>
              Server reports execution flag enabled. Approval, backup attestation, zero variance, valid preview fingerprint, and explicit confirmation remain mandatory.
            </span>
          </div>
        ) : null}

        {previewNotice && (
          <div className="p-3 text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-md">
            {previewNotice}
          </div>
        )}

        {showPreviewForm && canManage && (
          <form
            onSubmit={handleCreatePreview}
            className="bg-slate-50 border border-slate-200 rounded-lg p-4 space-y-4"
          >
            <div>
              <h4 className="text-sm font-semibold text-slate-900">
                Generate Read-Only Cutover Preview
              </h4>
              <p className="text-xs text-slate-600 mt-0.5">
                Scans existing legacy finance tables without mutating historical records or posting journal entries.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div>
                <label htmlFor="cutover-type" className="block text-xs font-medium text-slate-700 mb-1">
                  Cutover Type
                </label>
                <select
                  id="cutover-type"
                  value={cutoverType}
                  onChange={(e) => setCutoverType(e.target.value as CutoverType)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
                >
                  {CUTOVER_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {labelize(t)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="cutover-date" className="block text-xs font-medium text-slate-700 mb-1">
                  Cutover Date
                </label>
                <input
                  id="cutover-date"
                  type="date"
                  required
                  value={cutoverDate}
                  onChange={(e) => setCutoverDate(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
                />
              </div>
              <div>
                <label htmlFor="cutover-start" className="block text-xs font-medium text-slate-700 mb-1">
                  Source Start Date (optional)
                </label>
                <input
                  id="cutover-start"
                  type="date"
                  value={sourcePeriodStart}
                  onChange={(e) => setSourcePeriodStart(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
                />
              </div>
              <div>
                <label htmlFor="cutover-end" className="block text-xs font-medium text-slate-700 mb-1">
                  Source End Date (optional)
                </label>
                <input
                  id="cutover-end"
                  type="date"
                  value={sourcePeriodEnd}
                  onChange={(e) => setSourcePeriodEnd(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
                />
              </div>
            </div>
            {previewError && (
              <p className="text-xs text-rose-700">{previewError}</p>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="submit"
                disabled={creatingPreview}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-indigo-600 rounded-md hover:bg-indigo-700 disabled:opacity-60"
              >
                {creatingPreview && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                Run Read-Only Preview
              </button>
              <button
                type="button"
                onClick={() => setShowPreviewForm(false)}
                className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
              >
                Cancel
              </button>
            </div>
          </form>
        )}
      </section>

      <section className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 text-xs">
        {[
          ['Total Batches', stats.totalBatches],
          ['Draft / Previewed', stats.draftBatches],
          ['Pending Approval', stats.pendingApprovalBatches],
          ['Approved', stats.approvedBatches],
          ['Executed', stats.executedBatches],
          ['Blocked Batches', stats.blockedBatches],
          ['Total Source Records', stats.totalSourceRecords],
          ['Total Eligible Records', stats.totalEligibleRecords],
          ['Manual Review Records', stats.totalManualReviewRecords],
        ].map(([label, val]) => (
          <div key={String(label)} className="bg-white border border-slate-200 rounded-lg p-3.5">
            <p className="text-[11px] text-slate-500">{label}</p>
            <p className="text-xl font-semibold font-mono tabular-nums text-slate-900 mt-0.5">
              {val}
            </p>
          </div>
        ))}
        <div
          className={`border rounded-lg p-3.5 ${
            stats.totalVarianceMinor === 0n
              ? 'bg-emerald-50/40 border-emerald-200'
              : 'bg-rose-50 border-rose-200'
          }`}
        >
          <p className="text-[11px] text-slate-600">Reconciliation Variance</p>
          <p
            className={`text-base font-semibold font-mono tabular-nums mt-1 ${
              stats.totalVarianceMinor === 0n ? 'text-emerald-900' : 'text-rose-900'
            }`}
          >
            {stats.totalVarianceFormatted}
          </p>
        </div>
      </section>

      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="p-4 border-b border-slate-200 flex flex-wrap items-center gap-3">
          <select
            aria-label="Filter batches by status"
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value as '' | CutoverBatchStatus);
              setPage(1);
            }}
            className="px-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
          >
            <option value="">All statuses</option>
            {CUTOVER_BATCH_STATUSES.map((s) => (
              <option key={s} value={s}>
                {getCutoverBatchStatusMeta(s).label}
              </option>
            ))}
          </select>
          <select
            aria-label="Filter batches by type"
            value={typeFilter}
            onChange={(e) => {
              setTypeFilter(e.target.value as '' | CutoverType);
              setPage(1);
            }}
            className="px-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
          >
            <option value="">All cutover types</option>
            {CUTOVER_TYPES.map((t) => (
              <option key={t} value={t}>
                {labelize(t)}
              </option>
            ))}
          </select>
          <span className="text-xs font-mono text-slate-500 ml-auto">
            {pagination.total} batch(es)
          </span>
        </div>

        {error && (
          <div className="p-4 text-xs text-rose-800 bg-rose-50 border-b border-rose-200 flex items-center justify-between gap-2">
            <span>{error}</span>
            <button
              type="button"
              onClick={() => void loadBatches()}
              className="px-2.5 py-1 font-medium border border-rose-300 rounded bg-white"
            >
              Retry
            </button>
          </div>
        )}

        {loading && batches.length === 0 ? (
          <p className="p-6 text-xs text-slate-500">Loading cutover batches...</p>
        ) : batches.length === 0 ? (
          <p className="p-6 text-xs text-slate-500">
            No legacy cutover batches found matching the current filter.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="px-4 py-3">Batch</th>
                  <th className="px-4 py-3">Type / Scope</th>
                  <th className="px-4 py-3">Cutover Date</th>
                  <th className="px-4 py-3 text-right">Records (Elig / OB / Rev)</th>
                  <th className="px-4 py-3 text-right">Source Total</th>
                  <th className="px-4 py-3 text-right">Variance</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {batches.map((b) => {
                  const statusMeta = getCutoverBatchStatusMeta(b.status);
                  return (
                    <tr key={b.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3">
                        <p className="font-mono font-semibold text-slate-900">{b.batchNumber}</p>
                        <p className="text-[11px] text-slate-500">
                          {formatCutoverDateTime(b.previewedAt)}
                        </p>
                      </td>
                      <td className="px-4 py-3">
                        <p className="text-slate-900">{labelize(b.cutoverType)}</p>
                        <p className="text-[11px] text-slate-500">
                          {labelize(b.targetAccountingScope)}
                        </p>
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-700">{b.cutoverDate ?? '—'}</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">
                        {b.counts.totalRows} ({b.counts.eligibleRows} / {b.counts.openingBalanceRows} / {b.counts.manualReviewRows})
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">
                        {formatCutoverMoney(b.reconciliation.sourceTotalAmount, currencyCode)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">
                        {formatCutoverMoney(b.reconciliation.varianceAmount, currencyCode)}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-block px-2 py-0.5 text-[10px] font-medium uppercase border rounded ${statusMeta.badgeClass}`}
                        >
                          {statusMeta.label}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <button
                          type="button"
                          onClick={() => setSelectedBatchId(b.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-indigo-700 bg-white border border-indigo-200 rounded hover:bg-indigo-50"
                        >
                          <Eye className="h-3 w-3" aria-hidden="true" />
                          Inspect
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {pagination.totalPages > 1 && (
          <div className="px-4 py-3 border-t border-slate-200 flex items-center justify-between text-xs">
            <span className="text-slate-600">
              Page {pagination.page} of {pagination.totalPages}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="px-2.5 py-1 border border-slate-300 rounded bg-white disabled:opacity-50"
              >
                Previous
              </button>
              <button
                type="button"
                disabled={page >= pagination.totalPages}
                onClick={() => setPage((p) => p + 1)}
                className="px-2.5 py-1 border border-slate-300 rounded bg-white disabled:opacity-50"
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
