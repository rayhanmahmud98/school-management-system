import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  History,
  Loader2,
  Lock,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import type { AuthenticatedUser } from '../../../shared/schemas/auth.ts';
import { CUTOVER_EXECUTION_CONFIRMATION_PHRASE } from '../../../shared/schemas/finance.ts';
import { apiRequest } from '../../lib/api.ts';
import {
  BACKUP_ATTESTATION_NOTICE,
  EXECUTION_DISABLED_MESSAGE,
  EXECUTION_WARNING_MESSAGE,
  evaluateCutoverApprovalEligibility,
  evaluateCutoverExecutionUiState,
  extractBatchPreviewFingerprint,
  formatCutoverApiError,
  formatCutoverDateTime,
  formatCutoverMoney,
  generateCutoverExecutionIdempotencyKey,
  getCutoverExecutionEntryStatusClass,
  getCutoverExecutionStatusClass,
  hasStage6gPermissionUi,
  validateBackupAttestationForm,
} from './stage6gHelpers.ts';
import {
  labelize,
  type CutoverBackupAttestationDto,
  type CutoverBatchDto,
  type CutoverExecutionAvailabilityDto,
  type CutoverExecutionDto,
  type CutoverExecutionEntryDto,
  type CutoverPaginationDto,
} from './types.ts';

interface LegacyCutoverExecutionPanelProps {
  currentUser: AuthenticatedUser;
  batch: CutoverBatchDto;
  mode: 'approval_backup' | 'execution_history';
  currencyCode: string;
  canOpenSharedApprovals: boolean;
  onOpenSharedApprovals: () => void;
  onBatchChanged: () => void;
}

interface ApprovalSummaryRecord {
  id: string;
  requestNumber: string;
  status: string;
  reason: string;
  requestedBy: string;
  requestedByName: string | null;
  requestedAt: string;
  decidedBy: string | null;
  decidedByName: string | null;
  decidedAt: string | null;
  decisionReason: string | null;
  executedAt: string | null;
  payload: Record<string, unknown> | null;
}

export function LegacyCutoverExecutionPanel({
  currentUser,
  batch,
  mode,
  currencyCode,
  canOpenSharedApprovals,
  onOpenSharedApprovals,
  onBatchChanged,
}: LegacyCutoverExecutionPanelProps) {
  const canManage = hasStage6gPermissionUi(currentUser, 'finance.cutover.manage');
  const previewFingerprint = extractBatchPreviewFingerprint(batch);

  // Approval state
  const [approvalRecord, setApprovalRecord] = useState<ApprovalSummaryRecord | null>(null);
  const [approvalReason, setApprovalReason] = useState('');
  const [approvalSubmitting, setApprovalSubmitting] = useState(false);
  const [approvalError, setApprovalError] = useState<string | null>(null);
  const [approvalNotice, setApprovalNotice] = useState<string | null>(null);

  // Backup attestation state
  const [attestations, setAttestations] = useState<CutoverBackupAttestationDto[]>([]);
  const [attLoading, setAttLoading] = useState(false);
  const [attError, setAttError] = useState<string | null>(null);
  const [backupRef, setBackupRef] = useState('');
  const [backupConfirmed, setBackupConfirmed] = useState(false);
  const [attestationNote, setAttestationNote] = useState('');
  const [attSubmitting, setAttSubmitting] = useState(false);
  const [attFormError, setAttFormError] = useState<string | null>(null);
  const [attNotice, setAttNotice] = useState<string | null>(null);

  // Execution availability & history state
  const [availability, setAvailability] = useState<CutoverExecutionAvailabilityDto | null>(null);
  const [availLoading, setAvailLoading] = useState(false);
  const [availError, setAvailError] = useState<string | null>(null);

  const [executions, setExecutions] = useState<CutoverExecutionDto[]>([]);
  const [execPagination, setExecPagination] = useState<CutoverPaginationDto>({
    page: 1,
    pageSize: 25,
    total: 0,
    totalPages: 1,
  });
  const [execLoading, setExecLoading] = useState(false);
  const [execError, setExecError] = useState<string | null>(null);

  // Traceability entries
  const [selectedExecutionId, setSelectedExecutionId] = useState<string | null>(null);
  const [entries, setEntries] = useState<CutoverExecutionEntryDto[]>([]);
  const [entriesPagination, setEntriesPagination] = useState<CutoverPaginationDto>({
    page: 1,
    pageSize: 50,
    total: 0,
    totalPages: 1,
  });
  const [entriesLoading, setEntriesLoading] = useState(false);
  const [entriesError, setEntriesError] = useState<string | null>(null);

  // Execution confirmation state (duplicate-submission guarded via ref)
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmationInput, setConfirmationInput] = useState('');
  const [executing, setExecuting] = useState(false);
  const [executeError, setExecuteError] = useState<string | null>(null);
  const [executeResult, setExecuteResult] = useState<{
    execution: CutoverExecutionDto;
    alreadyExecuted: boolean;
  } | null>(null);
  const executingRef = useRef(false);

  const loadApproval = useCallback(async () => {
    if (!batch.approvalRequestId) {
      setApprovalRecord(null);
      return;
    }
    try {
      const res = await apiRequest<{ items: ApprovalSummaryRecord[] }>(
        '/api/finance/approvals?requestType=legacy_cutover&pageSize=100',
      );
      const match = res.items.find((i) => i.id === batch.approvalRequestId) ?? null;
      setApprovalRecord(match);
    } catch {
      // Non-fatal if caller lacks general approvals read permission
      setApprovalRecord(null);
    }
  }, [batch.approvalRequestId]);

  const loadAttestations = useCallback(async () => {
    setAttLoading(true);
    setAttError(null);
    try {
      const res = await apiRequest<{ items: CutoverBackupAttestationDto[] }>(
        `/api/finance/cutover/batches/${batch.id}/backup-attestations`,
      );
      setAttestations(res.items);
    } catch (err) {
      setAttError(formatCutoverApiError(err, 'Unable to load backup attestations.'));
    } finally {
      setAttLoading(false);
    }
  }, [batch.id]);

  const loadAvailability = useCallback(async () => {
    setAvailLoading(true);
    setAvailError(null);
    try {
      const res = await apiRequest<CutoverExecutionAvailabilityDto>(
        `/api/finance/cutover/execution-availability?batchId=${encodeURIComponent(batch.id)}`,
      );
      setAvailability(res);
    } catch (err) {
      setAvailError(formatCutoverApiError(err, 'Unable to check execution availability.'));
    } finally {
      setAvailLoading(false);
    }
  }, [batch.id]);

  const loadExecutions = useCallback(async () => {
    setExecLoading(true);
    setExecError(null);
    try {
      const res = await apiRequest<{
        items: CutoverExecutionDto[];
        pagination: CutoverPaginationDto;
      }>(`/api/finance/cutover/batches/${batch.id}/executions?page=1&pageSize=25`);
      setExecutions(res.items);
      setExecPagination(res.pagination);
      if (res.items[0] && !selectedExecutionId) {
        setSelectedExecutionId(res.items[0].id);
      }
    } catch (err) {
      setExecError(formatCutoverApiError(err, 'Unable to load execution history.'));
    } finally {
      setExecLoading(false);
    }
  }, [batch.id, selectedExecutionId]);

  const loadEntries = useCallback(async (executionId: string) => {
    setEntriesLoading(true);
    setEntriesError(null);
    try {
      const res = await apiRequest<{
        items: CutoverExecutionEntryDto[];
        pagination: CutoverPaginationDto;
      }>(`/api/finance/cutover/executions/${executionId}/entries?page=1&pageSize=100`);
      setEntries(res.items);
      setEntriesPagination(res.pagination);
    } catch (err) {
      setEntriesError(formatCutoverApiError(err, 'Unable to load source-to-journal entries.'));
    } finally {
      setEntriesLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadApproval();
    void loadAttestations();
    void loadAvailability();
    if (mode === 'execution_history') {
      void loadExecutions();
    }
  }, [loadApproval, loadAttestations, loadAvailability, loadExecutions, mode]);

  useEffect(() => {
    if (mode === 'execution_history' && selectedExecutionId) {
      void loadEntries(selectedExecutionId);
    }
  }, [loadEntries, mode, selectedExecutionId]);

  const approvalEligibility = evaluateCutoverApprovalEligibility(batch, currentUser);
  const latestAttestation = attestations.find((a) => a.backupVerifiedConfirmed) ?? null;
  const executionUi = evaluateCutoverExecutionUiState({
    batch,
    user: { id: currentUser.id, role: currentUser.role, permissions: currentUser.permissions },
    availability,
    latestAttestation,
  });

  const handleSubmitApproval = async (e: FormEvent) => {
    e.preventDefault();
    setApprovalError(null);
    setApprovalNotice(null);
    const trimmed = approvalReason.trim();
    if (trimmed.length < 5) {
      setApprovalError('Provide an approval submission reason (minimum 5 characters).');
      return;
    }
    setApprovalSubmitting(true);
    try {
      await apiRequest(`/api/finance/cutover/batches/${batch.id}/submit-approval`, {
        method: 'POST',
        body: JSON.stringify({ reason: trimmed }),
      });
      setApprovalReason('');
      setApprovalNotice('Batch submitted to the unified Finance Approval Queue.');
      onBatchChanged();
      await loadApproval();
    } catch (err) {
      setApprovalError(formatCutoverApiError(err, 'Unable to submit approval request.'));
    } finally {
      setApprovalSubmitting(false);
    }
  };

  const handleCreateAttestation = async (e: FormEvent) => {
    e.preventDefault();
    setAttFormError(null);
    setAttNotice(null);
    const check = validateBackupAttestationForm(backupRef, backupConfirmed);
    if (!check.valid) {
      setAttFormError(check.error);
      return;
    }
    setAttSubmitting(true);
    try {
      await apiRequest(`/api/finance/cutover/batches/${batch.id}/backup-attestations`, {
        method: 'POST',
        body: JSON.stringify({
          backupReference: backupRef.trim(),
          backupVerifiedConfirmed: true,
          attestationNote: attestationNote.trim() || undefined,
        }),
      });
      setBackupRef('');
      setBackupConfirmed(false);
      setAttestationNote('');
      setAttNotice('Immutable backup attestation recorded using your session and server timestamp.');
      await Promise.all([loadAttestations(), loadAvailability()]);
    } catch (err) {
      setAttFormError(formatCutoverApiError(err, 'Unable to record backup attestation.'));
    } finally {
      setAttSubmitting(false);
    }
  };

  const handleExecuteCutover = async () => {
    if (executingRef.current || !executionUi.canClickExecute) return;
    if (confirmationInput !== CUTOVER_EXECUTION_CONFIRMATION_PHRASE) {
      setExecuteError(`Type "${CUTOVER_EXECUTION_CONFIRMATION_PHRASE}" to confirm.`);
      return;
    }
    executingRef.current = true;
    setExecuting(true);
    setExecuteError(null);
    setExecuteResult(null);
    try {
      const idempotencyKey = generateCutoverExecutionIdempotencyKey(batch.batchNumber);
      const res = await apiRequest<{
        execution: CutoverExecutionDto;
        alreadyExecuted: boolean;
      }>(`/api/finance/cutover/batches/${batch.id}/execute`, {
        method: 'POST',
        body: JSON.stringify({
          idempotencyKey,
          confirmationPhrase: CUTOVER_EXECUTION_CONFIRMATION_PHRASE,
        }),
      });
      setExecuteResult(res);
      setConfirmOpen(false);
      setConfirmationInput('');
      setSelectedExecutionId(res.execution.id);
      onBatchChanged();
      await Promise.all([loadAvailability(), loadExecutions()]);
    } catch (err) {
      setExecuteError(
        formatCutoverApiError(
          err,
          'Cutover execution failed and all financial writes were rolled back.',
        ),
      );
      await Promise.all([loadAvailability(), loadExecutions()]);
    } finally {
      executingRef.current = false;
      setExecuting(false);
    }
  };

  const approvedFingerprint =
    typeof approvalRecord?.payload?.previewFingerprint === 'string'
      ? approvalRecord.payload.previewFingerprint
      : previewFingerprint;

  if (mode === 'approval_backup') {
    const canAddAttestation =
      canManage &&
      batch.status !== 'completed' &&
      batch.status !== 'cancelled' &&
      batch.status !== 'rejected';

    return (
      <div className="space-y-6">
        <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h4 className="text-sm font-semibold text-slate-900">
                Unified Maker / Checker Approval
              </h4>
              <p className="text-xs text-slate-600 mt-0.5">
                Requester, approver, and executor must be distinct authorized users (no administrator bypass).
              </p>
            </div>
            {canOpenSharedApprovals && (
              <button
                type="button"
                onClick={onOpenSharedApprovals}
                className="px-3 py-1.5 text-xs font-medium text-indigo-700 bg-indigo-50 border border-indigo-200 rounded-md hover:bg-indigo-100"
              >
                Open Finance Approval Queue
              </button>
            )}
          </div>

          <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-xs bg-slate-50 border border-slate-200 rounded-md p-4">
            <div>
              <dt className="text-slate-500">Approval Status</dt>
              <dd className="font-semibold text-slate-900 mt-0.5">
                {approvalRecord ? labelize(approvalRecord.status) : batch.approvalRequestId ? 'Linked (queue restricted)' : 'Not Submitted'}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Requesting User</dt>
              <dd className="font-medium text-slate-900 mt-0.5">
                {approvalRecord?.requestedByName ?? batch.requestedByName ?? batch.requestedBy}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Request Timestamp</dt>
              <dd className="font-mono text-slate-800 mt-0.5">
                {formatCutoverDateTime(approvalRecord?.requestedAt ?? batch.previewedAt)}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Approving User</dt>
              <dd className="font-medium text-slate-900 mt-0.5">
                {approvalRecord?.decidedByName ?? batch.approvedByName ?? (batch.approvedBy ? batch.approvedBy : '—')}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Decision Timestamp</dt>
              <dd className="font-mono text-slate-800 mt-0.5">
                {formatCutoverDateTime(approvalRecord?.decidedAt ?? batch.approvedAt)}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Approved Batch</dt>
              <dd className="font-mono text-slate-800 mt-0.5">{batch.batchNumber}</dd>
            </div>
            <div className="sm:col-span-2 lg:col-span-3">
              <dt className="text-slate-500">Approved Preview Fingerprint (SHA-256)</dt>
              <dd className="font-mono text-[11px] text-slate-800 break-all mt-0.5">
                {approvedFingerprint ?? 'Not generated'}
              </dd>
            </div>
            {approvalRecord?.reason && (
              <div className="sm:col-span-2 lg:col-span-3">
                <dt className="text-slate-500">Approval Request Reason</dt>
                <dd className="text-slate-800 mt-0.5">{approvalRecord.reason}</dd>
              </div>
            )}
            {approvalRecord?.decisionReason && (
              <div className="sm:col-span-2 lg:col-span-3">
                <dt className="text-slate-500">Decision Reason</dt>
                <dd className="text-slate-800 mt-0.5">{approvalRecord.decisionReason}</dd>
              </div>
            )}
          </dl>

          {approvalError && (
            <div className="p-3 text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-md">
              {approvalError}
            </div>
          )}
          {approvalNotice && (
            <div className="p-3 text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-md">
              {approvalNotice}
            </div>
          )}

          {approvalEligibility.canSubmit ? (
            <form onSubmit={handleSubmitApproval} className="space-y-3 border-t border-slate-200 pt-4">
              <label className="block text-xs font-medium text-slate-700" htmlFor="cutover-approval-reason">
                Submission Reason for Independent Checker
              </label>
              <textarea
                id="cutover-approval-reason"
                rows={2}
                value={approvalReason}
                onChange={(e) => setApprovalReason(e.target.value)}
                placeholder="Explain the cutover scope and confirm reconciliation was reviewed..."
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              />
              <button
                type="submit"
                disabled={approvalSubmitting}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-indigo-600 rounded-md hover:bg-indigo-700 disabled:opacity-60"
              >
                {approvalSubmitting && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                Submit for Independent Approval
              </button>
            </form>
          ) : (
            <p className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-md px-3 py-2">
              Approval submission unavailable: {approvalEligibility.reason}
            </p>
          )}
        </section>

        <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h4 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
                <ShieldCheck className="h-4 w-4 text-slate-700" aria-hidden="true" />
                Backup Attestation (Immutable Operator Declarations)
              </h4>
              <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-3 py-2 mt-2">
                {BACKUP_ATTESTATION_NOTICE}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void loadAttestations()}
              className="p-1.5 text-slate-600 border border-slate-300 rounded-md hover:bg-slate-50"
              aria-label="Refresh backup attestations"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${attLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
            </button>
          </div>

          {attError && (
            <div className="p-3 text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-md flex items-center justify-between gap-2">
              <span>{attError}</span>
              <button
                type="button"
                onClick={() => void loadAttestations()}
                className="px-2 py-1 font-medium border border-rose-300 rounded bg-white"
              >
                Retry
              </button>
            </div>
          )}

          {canAddAttestation && (
            <form onSubmit={handleCreateAttestation} className="space-y-3 bg-slate-50 border border-slate-200 rounded-md p-4">
              <p className="text-xs font-medium text-slate-800">Record New Backup Attestation</p>
              <p className="text-[11px] text-slate-500">
                Attesting user and timestamp are assigned automatically by the server from your authenticated session.
              </p>
              <div>
                <label htmlFor="cutover-backup-ref" className="block text-xs font-medium text-slate-700 mb-1">
                  Backup Reference Identifier
                </label>
                <input
                  id="cutover-backup-ref"
                  type="text"
                  value={backupRef}
                  onChange={(e) => setBackupRef(e.target.value)}
                  maxLength={200}
                  placeholder="e.g., pg_dump-prod-2026-12-30-sha256"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                />
              </div>
              <div>
                <label htmlFor="cutover-backup-note" className="block text-xs font-medium text-slate-700 mb-1">
                  Optional Verification Note
                </label>
                <input
                  id="cutover-backup-note"
                  type="text"
                  value={attestationNote}
                  onChange={(e) => setAttestationNote(e.target.value)}
                  maxLength={500}
                  placeholder="Optional reference to scratch restore check"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                />
              </div>
              <label className="flex items-start gap-2 text-xs text-slate-800">
                <input
                  type="checkbox"
                  checked={backupConfirmed}
                  onChange={(e) => setBackupConfirmed(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300"
                />
                <span>
                  I confirm that I independently verified a current database backup outside this application.
                </span>
              </label>
              {attFormError && (
                <p className="text-xs text-rose-700">{attFormError}</p>
              )}
              {attNotice && (
                <p className="text-xs text-emerald-700">{attNotice}</p>
              )}
              <button
                type="submit"
                disabled={attSubmitting}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-60"
              >
                {attSubmitting && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                Record Backup Attestation
              </button>
            </form>
          )}

          {attLoading ? (
            <p className="text-xs text-slate-500">Loading backup attestations...</p>
          ) : attestations.length === 0 ? (
            <p className="text-xs text-slate-500">No backup attestation recorded for this batch yet.</p>
          ) : (
            <div className="overflow-x-auto border border-slate-200 rounded-md">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5">Backup Reference</th>
                    <th className="px-4 py-2.5">Attesting User</th>
                    <th className="px-4 py-2.5">Timestamp (Server)</th>
                    <th className="px-4 py-2.5">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {attestations.map((att) => (
                    <tr key={att.id}>
                      <td className="px-4 py-2.5">
                        <p className="font-mono font-medium text-slate-900">{att.backupReference}</p>
                        {att.attestationNote && (
                          <p className="text-[11px] text-slate-500 mt-0.5">{att.attestationNote}</p>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-slate-700">
                        {att.attestedByName ?? att.attestedBy}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-slate-700">
                        {formatCutoverDateTime(att.attestedAt)}
                      </td>
                      <td className="px-4 py-2.5">
                        <span className="inline-block px-2 py-0.5 text-[10px] font-medium uppercase border rounded bg-emerald-50 text-emerald-800 border-emerald-200">
                          Declared (Immutable)
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h4 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
              {executionUi.executionEnabled ? (
                <ShieldCheck className="h-4 w-4 text-emerald-700" aria-hidden="true" />
              ) : (
                <Lock className="h-4 w-4 text-slate-600" aria-hidden="true" />
              )}
              Guarded Execution Controls
            </h4>
            <p className="text-xs text-slate-600 mt-0.5">
              Execution availability is determined exclusively by the server.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void Promise.all([loadAvailability(), loadExecutions()])}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${availLoading || execLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh Status
          </button>
        </div>

        {availError && (
          <div className="p-3 text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-md">
            {availError}
          </div>
        )}

        {!executionUi.executionEnabled && (
          <div className="p-3.5 text-xs text-slate-900 bg-slate-100 border border-slate-300 rounded-md flex items-center gap-2 font-medium">
            <Lock className="h-4 w-4 text-slate-600 shrink-0" aria-hidden="true" />
            <span>{EXECUTION_DISABLED_MESSAGE}</span>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div className="border border-slate-200 rounded-md p-3 bg-slate-50">
            <p className="text-slate-500">Server Feature Flag</p>
            <p className="font-semibold text-slate-900 mt-0.5">
              {availability ? (availability.executionEnabled ? 'Enabled' : 'Disabled') : 'Checking...'}
            </p>
          </div>
          <div className="border border-slate-200 rounded-md p-3 bg-slate-50">
            <p className="text-slate-500">Approval Status</p>
            <p className="font-semibold text-slate-900 mt-0.5">{labelize(batch.status)}</p>
          </div>
          <div className="border border-slate-200 rounded-md p-3 bg-slate-50">
            <p className="text-slate-500">Backup Attestation</p>
            <p className="font-semibold text-slate-900 mt-0.5">
              {latestAttestation ? 'Recorded' : 'Missing'}
            </p>
          </div>
          <div className="border border-slate-200 rounded-md p-3 bg-slate-50">
            <p className="text-slate-500">Reconciliation / Fingerprint</p>
            <p className="font-semibold text-slate-900 mt-0.5">
              {batch.reconciliation.isReconciled && previewFingerprint ? 'Valid' : 'Blocked'}
            </p>
          </div>
        </div>

        {executionUi.unmetPreconditions.length > 0 && (
          <div className="border border-amber-200 bg-amber-50 rounded-md p-4 space-y-1.5">
            <p className="text-xs font-semibold text-amber-900 flex items-center gap-1.5">
              <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
              Unmet Execution Preconditions
            </p>
            <ul className="list-disc list-inside text-xs text-amber-800 space-y-1">
              {executionUi.unmetPreconditions.map((b) => (
                <li key={b.code}>{b.message}</li>
              ))}
            </ul>
          </div>
        )}

        <div className="p-3.5 text-xs text-rose-900 bg-rose-50 border border-rose-200 rounded-md">
          {EXECUTION_WARNING_MESSAGE}
        </div>

        {executeError && (
          <div className="p-3 text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-md">
            {executeError}
          </div>
        )}

        {executeResult && (
          <div className="p-3.5 text-xs text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-md flex items-start gap-2">
            <CheckCircle2 className="h-4 w-4 text-emerald-700 shrink-0 mt-0.5" aria-hidden="true" />
            <div>
              <p className="font-semibold">
                {executeResult.alreadyExecuted
                  ? 'Execution already completed previously (idempotent response).'
                  : 'Cutover batch executed successfully.'}
              </p>
              <p className="mt-0.5 font-mono">
                Execution {executeResult.execution.id} · Posted {executeResult.execution.executedSourceCount} bridge ·{' '}
                {executeResult.execution.openingBalanceCount} opening balance · {executeResult.execution.journalEntriesCreated} journal(s)
              </p>
            </div>
          </div>
        )}

        {executionUi.canShowExecuteAction && !confirmOpen && (
          <button
            type="button"
            disabled={!executionUi.canClickExecute || executing}
            onClick={() => {
              setExecuteError(null);
              setConfirmationInput('');
              setConfirmOpen(true);
            }}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-rose-700 rounded-md hover:bg-rose-800 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            Execute Approved Cutover
          </button>
        )}

        {confirmOpen && (
          <div className="border border-rose-300 bg-rose-50 rounded-md p-4 space-y-3">
            <p className="text-xs font-semibold text-rose-900">
              Confirm Guarded Cutover Execution
            </p>
            <p className="text-xs text-rose-800">{EXECUTION_WARNING_MESSAGE}</p>
            <div>
              <label htmlFor="cutover-exec-confirm-input" className="block text-xs font-medium text-rose-900 mb-1">
                Type <span className="font-mono font-semibold">{CUTOVER_EXECUTION_CONFIRMATION_PHRASE}</span> to confirm
              </label>
              <input
                id="cutover-exec-confirm-input"
                type="text"
                value={confirmationInput}
                onChange={(e) => setConfirmationInput(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-rose-300 rounded-md bg-white font-mono"
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={
                  executing ||
                  !executionUi.canClickExecute ||
                  confirmationInput !== CUTOVER_EXECUTION_CONFIRMATION_PHRASE
                }
                onClick={() => void handleExecuteCutover()}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-rose-700 rounded-md hover:bg-rose-800 disabled:opacity-50"
              >
                {executing && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                Confirm & Execute
              </button>
              <button
                type="button"
                disabled={executing}
                onClick={() => {
                  setConfirmOpen(false);
                  setConfirmationInput('');
                }}
                className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </section>

      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
          <h4 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
            <History className="h-4 w-4 text-slate-600" aria-hidden="true" />
            Execution History (Read-Only)
          </h4>
          <span className="text-xs font-mono text-slate-500">{execPagination.total} attempt(s)</span>
        </div>

        {execError && (
          <div className="p-4 text-xs text-rose-800 bg-rose-50 border-b border-rose-200 flex items-center justify-between gap-2">
            <span>{execError}</span>
            <button
              type="button"
              onClick={() => void loadExecutions()}
              className="px-2 py-1 font-medium border border-rose-300 rounded bg-white"
            >
              Retry
            </button>
          </div>
        )}

        {execLoading ? (
          <p className="p-5 text-xs text-slate-500">Loading execution history...</p>
        ) : executions.length === 0 ? (
          <p className="p-5 text-xs text-slate-500">No execution attempts recorded for this batch.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="px-4 py-2.5">Execution / Batch</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5">Executing User / Time</th>
                  <th className="px-4 py-2.5">Approval Ref</th>
                  <th className="px-4 py-2.5 text-right">Posted / Skipped / Blocked</th>
                  <th className="px-4 py-2.5 text-right">Debit / Credit</th>
                  <th className="px-4 py-2.5">Traceability</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {executions.map((ex) => (
                  <tr key={ex.id} className={selectedExecutionId === ex.id ? 'bg-indigo-50/40' : ''}>
                    <td className="px-4 py-2.5 font-mono text-[11px] text-slate-800">
                      <p className="font-semibold">{ex.id}</p>
                      <p className="text-slate-500">{ex.batchId}</p>
                    </td>
                    <td className="px-4 py-2.5">
                      <span
                        className={`inline-block px-2 py-0.5 text-[10px] font-medium uppercase border rounded ${getCutoverExecutionStatusClass(
                          ex.status,
                        )}`}
                      >
                        {labelize(ex.status)}
                      </span>
                      {ex.failureSummary && (
                        <p className="text-[11px] text-rose-700 mt-1 max-w-xs">{ex.failureSummary}</p>
                      )}
                    </td>
                    <td className="px-4 py-2.5">
                      <p className="text-slate-900">{ex.executedByName ?? ex.executedBy}</p>
                      <p className="font-mono text-[11px] text-slate-500">
                        {formatCutoverDateTime(ex.completedAt ?? ex.startedAt)}
                      </p>
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[11px] text-slate-700">
                      {ex.approvalRequestId}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                      {ex.executedSourceCount + ex.openingBalanceCount} / {ex.skippedCount} / {ex.blockedCount}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                      <p>{formatCutoverMoney(ex.totalDebitPosted, ex.currencyCode || currencyCode)}</p>
                      <p className="text-slate-500">
                        {formatCutoverMoney(ex.totalCreditPosted, ex.currencyCode || currencyCode)}
                      </p>
                    </td>
                    <td className="px-4 py-2.5">
                      <button
                        type="button"
                        onClick={() => setSelectedExecutionId(ex.id)}
                        className="px-2.5 py-1 text-[11px] font-medium text-indigo-700 bg-white border border-indigo-200 rounded hover:bg-indigo-50"
                      >
                        View Entries
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {selectedExecutionId && (
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-sm font-semibold text-slate-900">
                Source-to-Journal Traceability (Read-Only)
              </h4>
              <p className="text-[11px] font-mono text-slate-500 mt-0.5">
                Execution {selectedExecutionId}
              </p>
            </div>
            <span className="text-xs font-mono text-slate-500">
              {entriesPagination.total} entry/entries
            </span>
          </div>

          {entriesError && (
            <div className="p-4 text-xs text-rose-800 bg-rose-50 border-b border-rose-200">
              {entriesError}
            </div>
          )}

          {entriesLoading ? (
            <p className="p-5 text-xs text-slate-500">Loading traceability entries...</p>
          ) : entries.length === 0 ? (
            <p className="p-5 text-xs text-slate-500">No execution entries recorded for this attempt.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5">Source Table / Record ID</th>
                    <th className="px-4 py-2.5">Classification</th>
                    <th className="px-4 py-2.5 text-right">Amount</th>
                    <th className="px-4 py-2.5">Journal Ref</th>
                    <th className="px-4 py-2.5">Account Tx Ref</th>
                    <th className="px-4 py-2.5">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {entries.map((entry) => (
                    <tr key={entry.id}>
                      <td className="px-4 py-2.5">
                        <p className="font-mono text-[11px] font-medium text-slate-900">
                          {entry.sourceTable}
                        </p>
                        <p className="font-mono text-[11px] text-slate-500">{entry.sourceRecordId}</p>
                      </td>
                      <td className="px-4 py-2.5 text-slate-700">{labelize(entry.classification)}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                        {formatCutoverMoney(entry.sourceAmount, entry.currencyCode || currencyCode)}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[11px] text-slate-800">
                        {entry.journalEntryNumber ?? entry.journalEntryId ?? '—'}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[11px] text-slate-700">
                        {entry.financialAccountTransactionId ?? '—'}
                      </td>
                      <td className="px-4 py-2.5">
                        <span
                          className={`inline-block px-2 py-0.5 text-[10px] font-medium uppercase border rounded ${getCutoverExecutionEntryStatusClass(
                            entry.entryStatus,
                          )}`}
                        >
                          {labelize(entry.entryStatus)}
                        </span>
                        {entry.statusReason && (
                          <p className="text-[11px] text-slate-500 mt-0.5 max-w-xs">
                            {entry.statusReason}
                          </p>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
