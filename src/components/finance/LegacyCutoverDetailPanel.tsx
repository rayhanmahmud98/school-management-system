import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Loader2,
  RefreshCw,
  Search,
  XCircle,
} from 'lucide-react';
import type { AuthenticatedUser } from '../../../shared/schemas/auth.ts';
import { CUTOVER_CLASSIFICATIONS, type CutoverClassification } from '../../../shared/schemas/finance.ts';
import { apiRequest } from '../../lib/api.ts';
import { LegacyCutoverExecutionPanel } from './LegacyCutoverExecutionPanel.tsx';
import {
  DEFAULT_CUTOVER_CURRENCY,
  extractBatchBlockers,
  extractBatchPreviewFingerprint,
  filterCutoverRowsClientSide,
  formatCutoverApiError,
  formatCutoverDateTime,
  formatCutoverMoney,
  getCutoverBatchStatusMeta,
  getCutoverClassificationMeta,
  hasStage6gPermissionUi,
  parseMoneyMinorSafe,
} from './stage6gHelpers.ts';
import {
  labelize,
  type CutoverBatchDto,
  type CutoverOpeningBalanceDto,
  type CutoverPaginationDto,
  type CutoverRowDto,
} from './types.ts';

interface LegacyCutoverDetailPanelProps {
  currentUser: AuthenticatedUser;
  batchId: string;
  currencyCode?: string;
  canOpenSharedApprovals: boolean;
  onOpenSharedApprovals: () => void;
  onBack: () => void;
  onBatchMutated: () => void;
}

type DetailTab = 'preview' | 'reconciliation' | 'approval_backup' | 'execution_history';

export function LegacyCutoverDetailPanel({
  currentUser,
  batchId,
  currencyCode = DEFAULT_CUTOVER_CURRENCY,
  canOpenSharedApprovals,
  onOpenSharedApprovals,
  onBack,
  onBatchMutated,
}: LegacyCutoverDetailPanelProps) {
  const canManage = hasStage6gPermissionUi(currentUser, 'finance.cutover.manage');

  const [detailTab, setDetailTab] = useState<DetailTab>('preview');
  const [batch, setBatch] = useState<CutoverBatchDto | null>(null);
  const [openingBalances, setOpeningBalances] = useState<CutoverOpeningBalanceDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Preview rows
  const [rows, setRows] = useState<CutoverRowDto[]>([]);
  const [rowsPagination, setRowsPagination] = useState<CutoverPaginationDto>({
    page: 1,
    pageSize: 50,
    total: 0,
    totalPages: 1,
  });
  const [rowsLoading, setRowsLoading] = useState(false);
  const [rowsError, setRowsError] = useState<string | null>(null);
  const [classificationFilter, setClassificationFilter] = useState<'' | CutoverClassification>('');
  const [rowSearch, setRowSearch] = useState('');
  const [rowPage, setRowPage] = useState(1);

  // Cancel batch state
  const [showCancelForm, setShowCancelForm] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);

  const loadDetail = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{
        batch: CutoverBatchDto;
        openingBalances: CutoverOpeningBalanceDto[];
      }>(`/api/finance/cutover/batches/${batchId}`);
      setBatch(res.batch);
      setOpeningBalances(res.openingBalances);
    } catch (err) {
      setError(formatCutoverApiError(err, 'Unable to load cutover batch details.'));
    } finally {
      setLoading(false);
    }
  }, [batchId]);

  const loadRows = useCallback(async () => {
    setRowsLoading(true);
    setRowsError(null);
    try {
      const qs = new URLSearchParams();
      qs.set('page', String(rowPage));
      qs.set('pageSize', '50');
      if (classificationFilter) qs.set('classification', classificationFilter);
      const res = await apiRequest<{
        items: CutoverRowDto[];
        pagination: CutoverPaginationDto;
      }>(`/api/finance/cutover/batches/${batchId}/rows?${qs.toString()}`);
      setRows(res.items);
      setRowsPagination(res.pagination);
    } catch (err) {
      setRowsError(formatCutoverApiError(err, 'Unable to load preview classification rows.'));
    } finally {
      setRowsLoading(false);
    }
  }, [batchId, classificationFilter, rowPage]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  useEffect(() => {
    void loadRows();
  }, [loadRows]);

  const filteredRows = useMemo(
    () => filterCutoverRowsClientSide(rows, rowSearch, classificationFilter),
    [rows, rowSearch, classificationFilter],
  );

  const handleCancelBatch = async () => {
    if (!batch) return;
    setCancelError(null);
    const trimmed = cancelReason.trim();
    if (trimmed.length < 3) {
      setCancelError('Provide a cancellation reason (minimum 3 characters).');
      return;
    }
    setCancelling(true);
    try {
      await apiRequest(`/api/finance/cutover/batches/${batch.id}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason: trimmed }),
      });
      setShowCancelForm(false);
      setCancelReason('');
      await loadDetail();
      onBatchMutated();
    } catch (err) {
      setCancelError(formatCutoverApiError(err, 'Unable to cancel cutover batch.'));
    } finally {
      setCancelling(false);
    }
  };

  if (loading && !batch) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-6 text-sm text-slate-600 flex items-center gap-2">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        Loading cutover batch details...
      </div>
    );
  }

  if (error && !batch) {
    return (
      <div className="bg-white border border-rose-200 rounded-lg p-6 space-y-3">
        <p className="text-sm text-rose-800">{error}</p>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadDetail()}
            className="px-3 py-1.5 text-xs font-medium text-white bg-rose-700 rounded-md"
          >
            Retry
          </button>
          <button
            type="button"
            onClick={onBack}
            className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md"
          >
            Back to Batches
          </button>
        </div>
      </div>
    );
  }

  if (!batch) return null;

  const statusMeta = getCutoverBatchStatusMeta(batch.status);
  const varianceMinor = parseMoneyMinorSafe(batch.reconciliation.varianceAmount);
  const blockers = extractBatchBlockers(batch);
  const fingerprint = extractBatchPreviewFingerprint(batch);
  const canCancel =
    canManage && (batch.status === 'draft' || batch.status === 'previewed');

  return (
    <div className="space-y-5">
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <button
              type="button"
              onClick={onBack}
              className="inline-flex items-center gap-1 text-xs font-medium text-indigo-700 hover:underline"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              Back to Cutover Batches
            </button>
            <div className="flex flex-wrap items-center gap-2.5">
              <h3 className="text-lg font-semibold text-slate-900 font-mono">
                {batch.batchNumber}
              </h3>
              <span
                className={`px-2 py-0.5 text-[11px] font-medium uppercase border rounded ${statusMeta.badgeClass}`}
              >
                {statusMeta.label}
              </span>
            </div>
            <p className="text-xs text-slate-600">
              {labelize(batch.cutoverType)} · Scope: {labelize(batch.targetAccountingScope)} ·
              Cutover Date: <span className="font-mono">{batch.cutoverDate ?? '—'}</span> ·
              Previewed: {formatCutoverDateTime(batch.previewedAt)}
            </p>
            {fingerprint && (
              <p className="text-[11px] font-mono text-slate-500 break-all">
                Preview Fingerprint: {fingerprint}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void Promise.all([loadDetail(), loadRows()])}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading || rowsLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
              Refresh Preview
            </button>
            {canCancel && (
              <button
                type="button"
                onClick={() => setShowCancelForm((v) => !v)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-rose-700 bg-white border border-rose-300 rounded-md hover:bg-rose-50"
              >
                <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                Cancel Draft
              </button>
            )}
          </div>
        </div>

        {showCancelForm && (
          <div className="p-4 bg-rose-50 border border-rose-200 rounded-md space-y-2.5">
            <label htmlFor="cutover-cancel-reason" className="block text-xs font-medium text-rose-900">
              Cancellation Reason
            </label>
            <input
              id="cutover-cancel-reason"
              type="text"
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              placeholder="Explain why this preview batch is being cancelled"
              className="w-full px-3 py-2 text-sm border border-rose-300 rounded-md bg-white"
            />
            {cancelError && <p className="text-xs text-rose-800">{cancelError}</p>}
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={cancelling}
                onClick={() => void handleCancelBatch()}
                className="px-3 py-1.5 text-xs font-medium text-white bg-rose-700 rounded-md disabled:opacity-60"
              >
                {cancelling ? 'Cancelling...' : 'Confirm Cancel'}
              </button>
              <button
                type="button"
                onClick={() => setShowCancelForm(false)}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md"
              >
                Keep Draft
              </button>
            </div>
          </div>
        )}

        <div className="flex flex-wrap gap-5 border-b border-slate-200 pt-2">
          {(
            [
              ['preview', 'Preview & Classifications'],
              ['reconciliation', 'Reconciliation'],
              ['approval_backup', 'Approval & Backup'],
              ['execution_history', 'Execution & Traceability'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setDetailTab(key)}
              className={`pb-2.5 text-xs font-semibold border-b-2 whitespace-nowrap ${
                detailTab === key
                  ? 'border-indigo-600 text-indigo-700'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {detailTab === 'preview' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
            {[
              ['Eligible Bridge', batch.counts.eligibleRows, 'text-emerald-800 bg-emerald-50 border-emerald-200'],
              ['Opening Balance', batch.counts.openingBalanceRows, 'text-indigo-800 bg-indigo-50 border-indigo-200'],
              ['Already GL Posted', batch.counts.alreadyPostedRows, 'text-sky-800 bg-sky-50 border-sky-200'],
              ['Duplicate Records', batch.counts.duplicateRows, 'text-slate-800 bg-slate-100 border-slate-300'],
              ['Missing Data', batch.counts.ineligibleRows, 'text-rose-800 bg-rose-50 border-rose-200'],
              ['Manual Review', batch.counts.manualReviewRows, 'text-amber-800 bg-amber-50 border-amber-200'],
            ].map(([label, count, cls]) => (
              <div key={String(label)} className={`border rounded-lg p-3 ${cls}`}>
                <p className="text-[11px] opacity-85">{label}</p>
                <p className="text-lg font-semibold font-mono tabular-nums mt-0.5">{count}</p>
              </div>
            ))}
          </div>

          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="p-4 border-b border-slate-200 flex flex-wrap items-center gap-3">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-2.5" aria-hidden="true" />
                <input
                  type="text"
                  aria-label="Search preview records"
                  value={rowSearch}
                  onChange={(e) => setRowSearch(e.target.value)}
                  placeholder="Search source ID, reference, reason, or account..."
                  className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                />
              </div>
              <select
                aria-label="Filter by classification"
                value={classificationFilter}
                onChange={(e) => {
                  setClassificationFilter(e.target.value as '' | CutoverClassification);
                  setRowPage(1);
                }}
                className="px-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
              >
                <option value="">All classifications</option>
                {CUTOVER_CLASSIFICATIONS.map((c) => (
                  <option key={c} value={c}>
                    {getCutoverClassificationMeta(c).label}
                  </option>
                ))}
              </select>
              <span className="text-xs font-mono text-slate-500">
                {rowsPagination.total} total record(s)
              </span>
            </div>

            {rowsError && (
              <div className="p-4 text-xs text-rose-800 bg-rose-50 border-b border-rose-200 flex items-center justify-between gap-2">
                <span>{rowsError}</span>
                <button
                  type="button"
                  onClick={() => void loadRows()}
                  className="px-2 py-1 font-medium border border-rose-300 rounded bg-white"
                >
                  Retry
                </button>
              </div>
            )}

            {rowsLoading ? (
              <p className="p-6 text-xs text-slate-500">Loading classification records...</p>
            ) : filteredRows.length === 0 ? (
              <p className="p-6 text-xs text-slate-500">No preview records match the selected filters.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                    <tr>
                      <th className="px-4 py-2.5">Source Table / Record ID</th>
                      <th className="px-4 py-2.5">Ref / Date</th>
                      <th className="px-4 py-2.5 text-right">Amount (Read-Only)</th>
                      <th className="px-4 py-2.5">Classification</th>
                      <th className="px-4 py-2.5">Target DR / CR</th>
                      <th className="px-4 py-2.5">GL Journal Ref</th>
                      <th className="px-4 py-2.5">Explanation</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {filteredRows.map((row) => {
                      const clsMeta = getCutoverClassificationMeta(row.classification);
                      const existingJeRef =
                        row.targetJournalEntryId ??
                        (typeof row.sourceSnapshot?.journalEntryId === 'string'
                          ? row.sourceSnapshot.journalEntryId
                          : typeof row.sourceSnapshot?.recognitionJournalEntryId === 'string'
                            ? row.sourceSnapshot.recognitionJournalEntryId
                            : null);
                      return (
                        <tr key={row.id} className="hover:bg-slate-50">
                          <td className="px-4 py-2.5">
                            <p className="font-medium text-slate-900">{labelize(row.sourceRecordType)}</p>
                            <p className="font-mono text-[11px] text-slate-500">{row.sourceRecordId}</p>
                          </td>
                          <td className="px-4 py-2.5">
                            <p className="font-mono text-[11px] text-slate-800">{row.sourceReference ?? '—'}</p>
                            <p className="font-mono text-[11px] text-slate-400">{row.sourceDate ?? '—'}</p>
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums font-medium text-slate-900">
                            {formatCutoverMoney(row.sourceAmount, currencyCode)}
                          </td>
                          <td className="px-4 py-2.5">
                            <span
                              className={`inline-block px-2 py-0.5 text-[10px] font-medium uppercase border rounded ${clsMeta.badgeClass}`}
                            >
                              {clsMeta.label}
                            </span>
                          </td>
                          <td className="px-4 py-2.5 font-mono text-[11px] text-slate-700">
                            {row.targetDebitAccountCode || row.targetCreditAccountCode
                              ? `${row.targetDebitAccountCode ?? '—'} / ${row.targetCreditAccountCode ?? '—'}`
                              : '—'}
                          </td>
                          <td className="px-4 py-2.5 font-mono text-[11px] text-slate-700">
                            {existingJeRef ?? '—'}
                          </td>
                          <td className="px-4 py-2.5 text-slate-600 max-w-xs">
                            {row.exclusionReason ?? 'Eligible under deterministic cutover rules.'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {rowsPagination.totalPages > 1 && (
              <div className="px-4 py-3 border-t border-slate-200 flex items-center justify-between text-xs">
                <span className="text-slate-600">
                  Page {rowsPagination.page} of {rowsPagination.totalPages}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={rowPage <= 1}
                    onClick={() => setRowPage((p) => Math.max(1, p - 1))}
                    className="px-2.5 py-1 border border-slate-300 rounded bg-white disabled:opacity-50"
                  >
                    Previous
                  </button>
                  <button
                    type="button"
                    disabled={rowPage >= rowsPagination.totalPages}
                    onClick={() => setRowPage((p) => p + 1)}
                    className="px-2.5 py-1 border border-slate-300 rounded bg-white disabled:opacity-50"
                  >
                    Next
                  </button>
                </div>
              </div>
            )}
          </section>
        </div>
      )}

      {detailTab === 'reconciliation' && (
        <div className="space-y-5">
          <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h4 className="text-sm font-semibold text-slate-900">
                  Batch Reconciliation Summary (Read-Only Calculated Figures)
                </h4>
                <p className="text-xs text-slate-600 mt-0.5">
                  Currency: <span className="font-mono font-semibold">{currencyCode}</span>. Calculated monetary amounts cannot be edited.
                </p>
              </div>
              <span
                className={`px-2.5 py-1 text-[11px] font-semibold uppercase border rounded ${
                  batch.reconciliation.isReconciled && varianceMinor === 0n
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                    : 'bg-rose-50 text-rose-800 border-rose-200'
                }`}
              >
                {batch.reconciliation.isReconciled && varianceMinor === 0n
                  ? 'Reconciled (Zero Variance)'
                  : 'Reconciliation Blocked'}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
              <div className="border border-slate-200 rounded-md p-4 bg-slate-50">
                <p className="text-slate-500">Source Financial Total (Eligible + Opening)</p>
                <p className="text-lg font-mono font-semibold tabular-nums text-slate-900 mt-1">
                  {formatCutoverMoney(batch.reconciliation.sourceTotalAmount, currencyCode)}
                </p>
              </div>
              <div className="border border-slate-200 rounded-md p-4 bg-slate-50">
                <p className="text-slate-500">Proposed Debit Total</p>
                <p className="text-lg font-mono font-semibold tabular-nums text-slate-900 mt-1">
                  {formatCutoverMoney(batch.reconciliation.proposedDebitTotal, currencyCode)}
                </p>
              </div>
              <div className="border border-slate-200 rounded-md p-4 bg-slate-50">
                <p className="text-slate-500">Proposed Credit Total</p>
                <p className="text-lg font-mono font-semibold tabular-nums text-slate-900 mt-1">
                  {formatCutoverMoney(batch.reconciliation.proposedCreditTotal, currencyCode)}
                </p>
              </div>
              <div className="border border-indigo-200 rounded-md p-4 bg-indigo-50/40">
                <p className="text-indigo-700">Opening Balance Total</p>
                <p className="text-lg font-mono font-semibold tabular-nums text-indigo-900 mt-1">
                  {formatCutoverMoney(batch.reconciliation.openingBalanceTotal, currencyCode)}
                </p>
              </div>
              <div className="border border-emerald-200 rounded-md p-4 bg-emerald-50/40">
                <p className="text-emerald-700">Eligible Row-Level Bridge Count</p>
                <p className="text-lg font-mono font-semibold tabular-nums text-emerald-900 mt-1">
                  {batch.counts.eligibleRows}
                </p>
              </div>
              <div
                className={`border rounded-md p-4 ${
                  varianceMinor === 0n
                    ? 'border-emerald-200 bg-emerald-50/40'
                    : 'border-rose-300 bg-rose-50'
                }`}
              >
                <p className={varianceMinor === 0n ? 'text-emerald-700' : 'text-rose-700'}>
                  Exact Reconciliation Variance
                </p>
                <p
                  className={`text-lg font-mono font-semibold tabular-nums mt-1 ${
                    varianceMinor === 0n ? 'text-emerald-900' : 'text-rose-900'
                  }`}
                >
                  {formatCutoverMoney(batch.reconciliation.varianceAmount, currencyCode)}
                </p>
              </div>
            </div>

            <div className="border border-slate-200 rounded-md p-4 text-xs space-y-2">
              <p className="font-semibold text-slate-800">Extended Source Categories</p>
              <p className="text-slate-600">
                Separate totals for already-GL-posted rows ({batch.counts.alreadyPostedRows} record(s)),
                unallocated receipts, student credit wallet liabilities, and refund liabilities are
                shown only when provided by the backend API. In the current backend extractor,
                preview scanning covers <span className="font-mono">student_fee_invoices</span>,{' '}
                <span className="font-mono">fee_payments</span>, and{' '}
                <span className="font-mono">fee_waivers</span>.
              </p>
            </div>

            {blockers.length > 0 && (
              <div className="p-4 border border-amber-200 bg-amber-50 rounded-md space-y-1.5">
                <p className="text-xs font-semibold text-amber-900 flex items-center gap-1.5">
                  <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                  Why This Batch Cannot Proceed
                </p>
                <ul className="list-disc list-inside text-xs text-amber-800 space-y-1">
                  {blockers.map((msg, i) => (
                    <li key={i}>{msg}</li>
                  ))}
                </ul>
              </div>
            )}
          </section>

          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200">
              <h4 className="text-sm font-semibold text-slate-900">
                Linked Opening Balance Records ({openingBalances.length})
              </h4>
            </div>
            {openingBalances.length === 0 ? (
              <p className="p-5 text-xs text-slate-500">
                No standalone opening balance records linked to this batch.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                    <tr>
                      <th className="px-4 py-2.5">Reference</th>
                      <th className="px-4 py-2.5">Category</th>
                      <th className="px-4 py-2.5">Ledger Account</th>
                      <th className="px-4 py-2.5">Direction</th>
                      <th className="px-4 py-2.5 text-right">Amount</th>
                      <th className="px-4 py-2.5">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {openingBalances.map((ob) => (
                      <tr key={ob.id}>
                        <td className="px-4 py-2.5 font-mono">{ob.referenceNumber}</td>
                        <td className="px-4 py-2.5">{labelize(ob.balanceCategory)}</td>
                        <td className="px-4 py-2.5 font-mono">
                          {ob.ledgerAccountCode ?? ob.ledgerAccountId} {ob.ledgerAccountName ? `· ${ob.ledgerAccountName}` : ''}
                        </td>
                        <td className="px-4 py-2.5 uppercase">{ob.direction}</td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                          {formatCutoverMoney(ob.openingAmount, currencyCode)}
                        </td>
                        <td className="px-4 py-2.5">{labelize(ob.status)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {(detailTab === 'approval_backup' || detailTab === 'execution_history') && (
        <LegacyCutoverExecutionPanel
          currentUser={currentUser}
          batch={batch}
          mode={detailTab}
          currencyCode={currencyCode}
          canOpenSharedApprovals={canOpenSharedApprovals}
          onOpenSharedApprovals={onOpenSharedApprovals}
          onBatchChanged={() => {
            void loadDetail();
            onBatchMutated();
          }}
        />
      )}
    </div>
  );
}
