import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  FilePlus2,
  Paperclip,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import type { AuthenticatedUser } from '../../../shared/schemas/auth.ts';
import {
  RECONCILIATION_SESSION_STATUSES,
  RECONCILIATION_STATEMENT_SOURCES,
  type ReconciliationSessionStatus,
  type ReconciliationStatementSource,
} from '../../../shared/schemas/finance.ts';
import { apiRequest } from '../../lib/api.ts';
import { ApprovalsPanel } from './ApprovalsPanel.tsx';
import { formatMinorToDecimal } from './financeCalculations.ts';
import { ReconciliationAdjustmentsPanel } from './ReconciliationAdjustmentsPanel.tsx';
import { ReconciliationCsvPanel } from './ReconciliationCsvPanel.tsx';
import { ReconciliationHistoryPanel } from './ReconciliationHistoryPanel.tsx';
import { ReconciliationMatchingPanel } from './ReconciliationMatchingPanel.tsx';
import {
  canDecideApprovalUi,
  downloadAttachmentBlob,
  extractSafeErrorMessage,
  formatFileSize,
  getStatusBadgeClass,
  readFileAsBase64,
} from './stage6dHelpers.ts';
import {
  computeReconOverviewStats,
  formatReconAmountWithSign,
  getReconSessionAvailableActions,
  hasStage6ePermissionUi,
  isNonZeroMinor,
  resolveReconAttachmentMime,
  validateCreateReconSessionInput,
  validateReconAttachmentFileMeta,
  validateReopenReason,
} from './stage6eHelpers.ts';
import {
  labelize,
  type FinancialAccountItem,
  type LedgerAccountItem,
  type ReconApprovalHistoryItemDto,
  type ReconMatchHistoryItemDto,
  type ReconSessionDetailDto,
  type ReconSessionListItemDto,
  type ReconSummaryDto,
} from './types.ts';

export type ReconSubTab =
  | 'overview'
  | 'sessions'
  | 'imports'
  | 'matching'
  | 'adjustments'
  | 'approvals'
  | 'history';

interface ReconciliationPanelProps {
  currentUser: AuthenticatedUser;
  today: string;
  money: (val: number | string) => string;
  canOpenSharedApprovals?: boolean;
  onOpenSharedApprovals?: () => void;
}

export function ReconciliationSummaryView({
  session,
  summary,
  money,
}: {
  session: ReconSessionListItemDto;
  summary: ReconSummaryDto;
  money: (val: number | string) => string;
}) {
  const diffNonZero = isNonZeroMinor(summary.unexplainedDifference);
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
        <div className="bg-white border border-slate-200 rounded-md p-3.5">
          <p className="text-slate-500">Statement balance (open → close)</p>
          <p className="text-sm font-mono font-semibold tabular-nums text-slate-900 mt-1">
            {formatReconAmountWithSign(summary.statementClosingBalance, money)}
          </p>
          <p className="text-[11px] font-mono text-slate-500 mt-0.5 tabular-nums">
            Open: {formatReconAmountWithSign(summary.statementOpeningBalance, money)}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-md p-3.5">
          <p className="text-slate-500">Book balance (open → close)</p>
          <p className="text-sm font-mono font-semibold tabular-nums text-slate-900 mt-1">
            {formatReconAmountWithSign(summary.bookClosingBalance, money)}
          </p>
          <p className="text-[11px] font-mono text-slate-500 mt-0.5 tabular-nums">
            Open: {formatReconAmountWithSign(summary.bookOpeningBalance, money)}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-md p-3.5">
          <p className="text-slate-500">Adjusted statement / book</p>
          <p className="text-sm font-mono font-semibold tabular-nums text-slate-900 mt-1">
            {formatReconAmountWithSign(summary.adjustedStatementBalance, money)}
          </p>
          <p className="text-[11px] font-mono text-slate-500 mt-0.5 tabular-nums">
            Book: {formatReconAmountWithSign(summary.adjustedBookBalance, money)}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-md p-3.5">
          <p className="text-slate-500">Unexplained variance ({session.currencyCode})</p>
          <p
            className={`text-sm font-mono font-semibold tabular-nums mt-1 ${
              diffNonZero ? 'text-rose-700' : 'text-emerald-700'
            }`}
          >
            {formatReconAmountWithSign(summary.unexplainedDifference, money)}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5">
            {summary.isBalanced ? 'Balanced' : 'Variance remains'} · v{session.version}
          </p>
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-5 gap-3 text-xs">
        <div className="border border-slate-200 rounded-md p-3 bg-slate-50">
          <p className="text-slate-500">Matched stmt / book</p>
          <p className="font-mono font-semibold tabular-nums text-slate-900 mt-0.5">
            {summary.matchedStatementCount} / {summary.matchedBookCount}
          </p>
        </div>
        <div className="border border-slate-200 rounded-md p-3 bg-slate-50">
          <p className="text-slate-500">Unmatched statement</p>
          <p
            className={`font-mono font-semibold tabular-nums mt-0.5 ${
              summary.unmatchedStatementCount > 0 ? 'text-amber-700' : 'text-slate-900'
            }`}
          >
            {summary.unmatchedStatementCount} · {formatReconAmountWithSign(summary.unmatchedStatementTotal, money)}
          </p>
        </div>
        <div className="border border-slate-200 rounded-md p-3 bg-slate-50">
          <p className="text-slate-500">Unmatched book</p>
          <p
            className={`font-mono font-semibold tabular-nums mt-0.5 ${
              summary.unmatchedBookCount > 0 ? 'text-amber-700' : 'text-slate-900'
            }`}
          >
            {summary.unmatchedBookCount} · {formatReconAmountWithSign(summary.unmatchedBookTotal, money)}
          </p>
        </div>
        <div className="border border-slate-200 rounded-md p-3 bg-slate-50">
          <p className="text-slate-500">Posted adjustments</p>
          <p className="font-mono font-semibold tabular-nums text-slate-900 mt-0.5">
            {summary.postedAdjustmentCount} · {formatReconAmountWithSign(summary.postedAdjustmentTotal, money)}
          </p>
        </div>
        <div className="border border-slate-200 rounded-md p-3 bg-slate-50">
          <p className="text-slate-500">Pending adjustments</p>
          <p
            className={`font-mono font-semibold tabular-nums mt-0.5 ${
              summary.pendingAdjustmentCount > 0 ? 'text-amber-700' : 'text-slate-900'
            }`}
          >
            {summary.pendingAdjustmentCount} · {formatReconAmountWithSign(summary.pendingAdjustmentTotal, money)}
          </p>
          {summary.pendingAdjustmentCount > 0 && (
            <p className="text-[10px] text-amber-700 mt-0.5">Not yet posted</p>
          )}
        </div>
      </div>

      {summary.completionBlockers.length > 0 ? (
        <div className="p-3 bg-amber-50 border border-amber-200 rounded-md text-xs text-amber-900 space-y-1">
          <p className="font-semibold flex items-center gap-1.5">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            Completion blockers ({summary.completionBlockers.length})
          </p>
          <ul className="list-disc pl-5 space-y-0.5">
            {summary.completionBlockers.map((b, i) => (
              <li key={i}>{b}</li>
            ))}
          </ul>
        </div>
      ) : (
        <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-md text-xs text-emerald-800 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
          All statement and book lines are resolved with zero unexplained difference.
        </div>
      )}
    </div>
  );
}

export function ReconciliationPanel({
  currentUser,
  today,
  money,
  onOpenSharedApprovals,
}: ReconciliationPanelProps) {
  const canCreate = hasStage6ePermissionUi(currentUser, 'finance.reconciliation.create');
  const canAdjust = hasStage6ePermissionUi(currentUser, 'finance.reconciliation.adjust');
  const canSubmit = hasStage6ePermissionUi(currentUser, 'finance.reconciliation.submit');
  const canApprove = hasStage6ePermissionUi(currentUser, 'finance.reconciliation.approve');
  const canReopen = hasStage6ePermissionUi(currentUser, 'finance.reconciliation.reopen');
  const canViewApprovalsQueue =
    currentUser.role === 'admin' ||
    canApprove ||
    canReopen ||
    canSubmit ||
    canAdjust ||
    currentUser.permissions.includes('finance.approvals.request') ||
    currentUser.permissions.includes('finance.approvals.decide');

  const [subTab, setSubTab] = useState<ReconSubTab>('overview');
  const [accounts, setAccounts] = useState<FinancialAccountItem[]>([]);
  const [ledgerAccounts, setLedgerAccounts] = useState<LedgerAccountItem[]>([]);

  // Filters & session list
  const [filterAccountId, setFilterAccountId] = useState('');
  const [filterStatus, setFilterStatus] = useState<ReconciliationSessionStatus | ''>('');
  const [filterFrom, setFilterFrom] = useState('');
  const [filterTo, setFilterTo] = useState('');
  const [sessions, setSessions] = useState<ReconSessionListItemDto[]>([]);
  const [sessionsTotal, setSessionsTotal] = useState(0);
  const [summariesBySessionId, setSummariesBySessionId] = useState<Record<string, ReconSummaryDto>>({});
  const [loadingSessions, setLoadingSessions] = useState(true);

  // Selected session detail
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ReconSessionDetailDto | null>(null);
  const [matches, setMatches] = useState<ReconMatchHistoryItemDto[]>([]);
  const [approvals, setApprovals] = useState<ReconApprovalHistoryItemDto[]>([]);
  const [loadingDetail, setLoadingDetail] = useState(false);

  // Feedback
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [working, setWorking] = useState(false);

  // Create session form
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newAccountId, setNewAccountId] = useState('');
  const [newStart, setNewStart] = useState(`${today.slice(0, 7)}-01`);
  const [newEnd, setNewEnd] = useState(today);
  const [newOpenBal, setNewOpenBal] = useState('0.00');
  const [newCloseBal, setNewCloseBal] = useState('0.00');
  const [newSource, setNewSource] = useState<ReconciliationStatementSource>('manual');
  const [newRef, setNewRef] = useState('');
  const [newNotes, setNewNotes] = useState('');

  // Statement evidence upload
  const [attDesc, setAttDesc] = useState('');
  const [attUploading, setAttUploading] = useState(false);

  // Lifecycle dialogs
  const [lifecycleModal, setLifecycleModal] = useState<
    | null
    | { kind: 'submit' | 'approve' | 'reject' | 'complete' | 'reopen' | 'cancel' }
  >(null);
  const [lifecycleReason, setLifecycleReason] = useState('');

  const loadReferenceData = useCallback(async () => {
    try {
      const [acctRes, ledgerRes] = await Promise.allSettled([
        apiRequest<{ items: FinancialAccountItem[] }>('/api/finance/accounts'),
        apiRequest<{ items: LedgerAccountItem[] }>('/api/finance/ledger/accounts?active=true'),
      ]);
      if (acctRes.status === 'fulfilled') {
        setAccounts(acctRes.value.items);
      }
      if (ledgerRes.status === 'fulfilled') {
        setLedgerAccounts(ledgerRes.value.items);
      }
    } catch {
      // Non-fatal reference fetch failure is surfaced by individual panels if needed.
    }
  }, []);

  const loadSessions = useCallback(async () => {
    setLoadingSessions(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (filterAccountId) qs.set('financialAccountId', filterAccountId);
      if (filterStatus) qs.set('status', filterStatus);
      if (filterFrom) qs.set('from', filterFrom);
      if (filterTo) qs.set('to', filterTo);
      qs.set('pageSize', '100');
      const res = await apiRequest<{
        total: number;
        page: number;
        pageSize: number;
        items: ReconSessionListItemDto[];
      }>(`/api/finance/reconciliation/sessions?${qs.toString()}`);
      setSessions(res.items);
      setSessionsTotal(res.total);

      // Hydrate backend-authoritative summaries for active (non-completed/cancelled) sessions (capped at 12).
      const activeIds = res.items
        .filter((s) => s.status !== 'completed' && s.status !== 'cancelled')
        .slice(0, 12)
        .map((s) => s.id);
      if (activeIds.length > 0) {
        const summaryResults = await Promise.allSettled(
          activeIds.map((id) =>
            apiRequest<{ sessionId: string; status: string; summary: ReconSummaryDto }>(
              `/api/finance/reconciliation/sessions/${id}/summary`,
            ),
          ),
        );
        const nextMap: Record<string, ReconSummaryDto> = {};
        for (const r of summaryResults) {
          if (r.status === 'fulfilled') {
            nextMap[r.value.sessionId] = r.value.summary;
          }
        }
        setSummariesBySessionId(nextMap);
      } else {
        setSummariesBySessionId({});
      }

      setSelectedSessionId((prev) => {
        if (prev && res.items.some((s) => s.id === prev)) return prev;
        return res.items[0]?.id ?? null;
      });
    } catch (err) {
      setError(extractSafeErrorMessage(err, 'Unable to load reconciliation sessions.'));
    } finally {
      setLoadingSessions(false);
    }
  }, [filterAccountId, filterStatus, filterFrom, filterTo]);

  const loadSessionDetail = useCallback(async (sessionId: string) => {
    setLoadingDetail(true);
    setError(null);
    try {
      const [detailRes, matchesRes, approvalsRes] = await Promise.all([
        apiRequest<ReconSessionDetailDto>(`/api/finance/reconciliation/sessions/${sessionId}`),
        apiRequest<{ items: ReconMatchHistoryItemDto[] }>(
          `/api/finance/reconciliation/sessions/${sessionId}/matches`,
        ),
        apiRequest<{ items: ReconApprovalHistoryItemDto[] }>(
          `/api/finance/reconciliation/sessions/${sessionId}/approvals`,
        ),
      ]);
      setDetail(detailRes);
      setMatches(matchesRes.items);
      setApprovals(approvalsRes.items);
      setSummariesBySessionId((prev) => ({ ...prev, [sessionId]: detailRes.summary }));
    } catch (err) {
      setError(extractSafeErrorMessage(err, 'Unable to load reconciliation session details.'));
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  useEffect(() => {
    void loadReferenceData();
  }, [loadReferenceData]);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  useEffect(() => {
    if (selectedSessionId) {
      void loadSessionDetail(selectedSessionId);
    } else {
      setDetail(null);
      setMatches([]);
      setApprovals([]);
    }
  }, [selectedSessionId, loadSessionDetail]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && lifecycleModal && !working) {
        setLifecycleModal(null);
        setLifecycleReason('');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lifecycleModal, working]);

  const overviewStats = useMemo(
    () => computeReconOverviewStats(sessions, summariesBySessionId),
    [sessions, summariesBySessionId],
  );

  const selectedCreateAccount = useMemo(
    () => accounts.find((a) => a.id === newAccountId) ?? null,
    [accounts, newAccountId],
  );

  const actions = useMemo(() => {
    if (!detail) return null;
    return getReconSessionAvailableActions(detail.session, detail.summary, currentUser);
  }, [detail, currentUser]);

  async function refreshAfterChange(message: string) {
    setNotice(message);
    if (selectedSessionId) {
      await loadSessionDetail(selectedSessionId);
    }
    await loadSessions();
  }

  async function handleCreateSession(e: React.FormEvent) {
    e.preventDefault();
    if (!canCreate || working) return;
    setError(null);
    setNotice(null);
    const validationErr = validateCreateReconSessionInput({
      financialAccountId: newAccountId,
      periodStartDate: newStart,
      periodEndDate: newEnd,
      statementOpeningBalance: newOpenBal,
      statementClosingBalance: newCloseBal,
    });
    if (validationErr) {
      setError(validationErr);
      return;
    }
    setWorking(true);
    try {
      const res = await apiRequest<{ id: string; sessionNumber: string; status: string }>(
        '/api/finance/reconciliation/sessions',
        {
          method: 'POST',
          body: JSON.stringify({
            financialAccountId: newAccountId,
            periodStartDate: newStart,
            periodEndDate: newEnd,
            statementOpeningBalance: newOpenBal.trim().replace(/,/g, ''),
            statementClosingBalance: newCloseBal.trim().replace(/,/g, ''),
            statementSource: newSource,
            statementReference: newRef.trim() || null,
            notes: newNotes.trim() || null,
          }),
        },
      );
      setShowCreateForm(false);
      setNewRef('');
      setNewNotes('');
      setNotice(`Created reconciliation session ${res.sessionNumber}.`);
      await loadSessions();
      setSelectedSessionId(res.id);
      setSubTab('sessions');
    } catch (err) {
      setError(extractSafeErrorMessage(err, 'Unable to create reconciliation session.'));
    } finally {
      setWorking(false);
    }
  }

  async function handleUploadEvidence(e: React.ChangeEvent<HTMLInputElement>) {
    if (!detail || !actions?.canUploadAttachment || attUploading) return;
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setNotice(null);
    const validationErr = validateReconAttachmentFileMeta(file);
    if (validationErr) {
      setError(validationErr);
      e.target.value = '';
      return;
    }
    setAttUploading(true);
    try {
      const contentBase64 = await readFileAsBase64(file);
      const mimeType = resolveReconAttachmentMime(file);
      const res = await apiRequest<{ originalFilename: string }>(
        `/api/finance/reconciliation/sessions/${detail.session.id}/attachments`,
        {
          method: 'POST',
          body: JSON.stringify({
            originalFilename: file.name,
            mimeType,
            contentBase64,
            description: attDesc.trim() || null,
          }),
        },
      );
      setAttDesc('');
      e.target.value = '';
      await refreshAfterChange(`Uploaded statement evidence "${res.originalFilename}".`);
    } catch (err) {
      setError(extractSafeErrorMessage(err, 'Unable to upload statement evidence.'));
      e.target.value = '';
    } finally {
      setAttUploading(false);
    }
  }

  async function handleDownloadEvidence(attachmentId: string, filename: string) {
    if (!detail) return;
    setError(null);
    try {
      await downloadAttachmentBlob(
        `/api/finance/reconciliation/sessions/${detail.session.id}/attachments/${attachmentId}`,
        filename,
      );
    } catch (err) {
      setError(extractSafeErrorMessage(err, 'Unable to download statement evidence.'));
    }
  }

  async function handleArchiveEvidence(attachmentId: string, filename: string) {
    if (!detail || working) return;
    setWorking(true);
    setError(null);
    try {
      await apiRequest(
        `/api/finance/reconciliation/sessions/${detail.session.id}/attachments/${attachmentId}`,
        { method: 'DELETE' },
      );
      await refreshAfterChange(`Archived attachment "${filename}".`);
    } catch (err) {
      setError(extractSafeErrorMessage(err, 'Unable to archive statement attachment.'));
    } finally {
      setWorking(false);
    }
  }

  async function handleLifecycleConfirm(e: React.FormEvent) {
    e.preventDefault();
    if (!detail || !lifecycleModal || working) return;
    const { kind } = lifecycleModal;
    const trimmed = lifecycleReason.trim();
    if ((kind === 'reject' || kind === 'cancel' || kind === 'reopen') && trimmed.length < 3) {
      setError(
        kind === 'reopen'
          ? validateReopenReason(trimmed)
          : `Provide a mandatory ${kind} reason (minimum 3 characters).`,
      );
      return;
    }
    setWorking(true);
    setError(null);
    setNotice(null);
    try {
      const base = `/api/finance/reconciliation/sessions/${detail.session.id}`;
      if (kind === 'submit') {
        const res = await apiRequest<{ requestNumber?: string }>(`${base}/submit`, {
          method: 'POST',
          body: JSON.stringify({ reason: trimmed || null }),
        });
        setLifecycleModal(null);
        setLifecycleReason('');
        await refreshAfterChange(
          `Session submitted for checker approval (${res.requestNumber ?? 'pending'}).`,
        );
      } else if (kind === 'approve') {
        await apiRequest(`${base}/approve`, {
          method: 'POST',
          body: JSON.stringify({ reason: trimmed || null }),
        });
        setLifecycleModal(null);
        setLifecycleReason('');
        await refreshAfterChange('Session approved. An authorized user may now complete and lock it.');
      } else if (kind === 'reject') {
        await apiRequest(`${base}/reject`, {
          method: 'POST',
          body: JSON.stringify({ reason: trimmed }),
        });
        setLifecycleModal(null);
        setLifecycleReason('');
        await refreshAfterChange('Session rejected and returned for revision.');
      } else if (kind === 'complete') {
        await apiRequest(`${base}/complete`, {
          method: 'POST',
          body: JSON.stringify({ notes: trimmed || null }),
        });
        setLifecycleModal(null);
        setLifecycleReason('');
        await refreshAfterChange(`Session ${detail.session.sessionNumber} completed and locked.`);
      } else if (kind === 'reopen') {
        const res = await apiRequest<{ requestNumber?: string }>(`${base}/reopen-request`, {
          method: 'POST',
          body: JSON.stringify({ reason: trimmed }),
        });
        setLifecycleModal(null);
        setLifecycleReason('');
        await refreshAfterChange(
          `Reopen request ${res.requestNumber ?? ''} submitted to the shared Approval Queue.`,
        );
      } else if (kind === 'cancel') {
        await apiRequest(`${base}/cancel`, {
          method: 'POST',
          body: JSON.stringify({ reason: trimmed }),
        });
        setLifecycleModal(null);
        setLifecycleReason('');
        await refreshAfterChange(`Session ${detail.session.sessionNumber} cancelled.`);
      }
    } catch (err) {
      setError(extractSafeErrorMessage(err, `Unable to ${kind} reconciliation session.`));
    } finally {
      setWorking(false);
    }
  }

  const subTabs: Array<{ id: ReconSubTab; label: string; show: boolean }> = [
    { id: 'overview', label: 'Overview', show: true },
    { id: 'sessions', label: 'Sessions', show: true },
    { id: 'imports', label: 'Statement Imports', show: true },
    { id: 'matching', label: 'Transaction Matching', show: true },
    { id: 'adjustments', label: 'Adjustments', show: true },
    { id: 'approvals', label: 'Approval Queue', show: canViewApprovalsQueue },
    { id: 'history', label: 'Reconciliation History', show: true },
  ];

  const activeAccounts = accounts.filter((a) => a.status === 'active');

  const noSessionSelectedPrompt = (
    <div className="bg-white border border-slate-200 rounded-lg p-6 text-xs text-slate-600 flex flex-wrap items-center justify-between gap-3">
      <p>Select or create a reconciliation session first to access this workspace.</p>
      <button
        type="button"
        onClick={() => setSubTab('sessions')}
        className="px-3 py-1.5 font-medium text-indigo-700 border border-indigo-200 bg-indigo-50 rounded-md hover:bg-indigo-100"
      >
        Go to Sessions
      </button>
    </div>
  );

  return (
    <div className="space-y-5">
      {/* Header & sub-navigation */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Financial Reconciliation</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Match bank, cash, and MFS statements against posted book transactions with maker/checker controls.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={loadingSessions || loadingDetail}
            onClick={() => {
              void loadSessions();
              if (selectedSessionId) void loadSessionDetail(selectedSessionId);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            Refresh
          </button>
          {canCreate && (
            <button
              type="button"
              onClick={() => {
                setShowCreateForm((v) => !v);
                setSubTab('sessions');
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-indigo-600 hover:bg-indigo-700 rounded-md whitespace-nowrap shrink-0"
            >
              <FilePlus2 className="w-3.5 h-3.5" aria-hidden="true" />
              New session
            </button>
          )}
        </div>
      </div>

      {/* Sub-navigation bar */}
      <nav aria-label="Reconciliation sections" className="border-b border-slate-200 flex overflow-x-auto gap-5">
        {subTabs
          .filter((t) => t.show)
          .map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => {
                if (t.id === 'approvals' && onOpenSharedApprovals) {
                  setSubTab('approvals');
                  return;
                }
                setSubTab(t.id);
              }}
              className={`pb-2.5 text-xs font-medium border-b-2 whitespace-nowrap shrink-0 ${
                subTab === t.id
                  ? 'border-indigo-600 text-indigo-700'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              {t.label}
            </button>
          ))}
      </nav>

      {error && (
        <div role="alert" className="p-3 text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-md">
          {error}
        </div>
      )}
      {notice && (
        <div role="status" className="p-3 text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-md">
          {notice}
        </div>
      )}

      {/* Selected session indicator bar (shown on item-level tabs) */}
      {subTab !== 'overview' && subTab !== 'approvals' && detail && (
        <div className="bg-slate-50 border border-slate-200 rounded-md px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="font-mono font-semibold text-slate-900">{detail.session.sessionNumber}</span>
            <span className="text-slate-600">
              {detail.session.accountCode} · {detail.session.accountName}
            </span>
            <span className="font-mono text-slate-500">
              {detail.session.periodStartDate} to {detail.session.periodEndDate}
            </span>
            <span className="text-slate-500">Currency: {detail.session.currencyCode}</span>
            <span
              className={`px-2 py-0.5 text-[10px] font-medium uppercase rounded border ${getStatusBadgeClass(
                detail.session.status,
              )}`}
            >
              {labelize(detail.session.status)}
            </span>
          </div>
          {sessions.length > 1 && (
            <select
              aria-label="Switch active reconciliation session"
              value={selectedSessionId ?? ''}
              onChange={(e) => setSelectedSessionId(e.target.value || null)}
              className="px-2 py-1 text-xs font-mono border border-slate-300 rounded bg-white"
            >
              {sessions.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.sessionNumber} · {s.accountCode} · {labelize(s.status)}
                </option>
              ))}
            </select>
          )}
        </div>
      )}

      {/* ================= OVERVIEW ================= */}
      {subTab === 'overview' && (
        <div className="space-y-5">
          {/* Account & date filters */}
          <div className="bg-white border border-slate-200 rounded-lg p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            <label className="block">
              <span className="text-slate-600 font-medium">Financial account</span>
              <select
                value={filterAccountId}
                onChange={(e) => setFilterAccountId(e.target.value)}
                className="mt-1 w-full px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
              >
                <option value="">All accounts</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.code} — {a.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="text-slate-600 font-medium">Status</span>
              <select
                value={filterStatus}
                onChange={(e) => setFilterStatus(e.target.value as ReconciliationSessionStatus | '')}
                className="mt-1 w-full px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
              >
                <option value="">All statuses</option>
                {RECONCILIATION_SESSION_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {labelize(s)}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="text-slate-600 font-medium">From date</span>
              <input
                type="date"
                value={filterFrom}
                onChange={(e) => setFilterFrom(e.target.value)}
                className="mt-1 w-full px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
              />
            </label>
            <label className="block">
              <span className="text-slate-600 font-medium">To date</span>
              <input
                type="date"
                value={filterTo}
                onChange={(e) => setFilterTo(e.target.value)}
                className="mt-1 w-full px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
              />
            </label>
          </div>

          {/* KPI strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="text-xs text-slate-500">Total sessions</p>
              <p className="text-xl font-mono font-semibold tabular-nums text-slate-900 mt-1">
                {sessionsTotal}
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                Draft {overviewStats.draftCount} · In review {overviewStats.inReviewCount} · Completed{' '}
                {overviewStats.completedCount}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="text-xs text-slate-500">Unmatched statement / book</p>
              <p className="text-xl font-mono font-semibold tabular-nums text-slate-900 mt-1">
                {overviewStats.activeUnmatchedStatementCount} / {overviewStats.activeUnmatchedBookCount}
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Across {overviewStats.summariesLoadedCount} active session(s)
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="text-xs text-slate-500">Pending adjustments</p>
              <p
                className={`text-xl font-mono font-semibold tabular-nums mt-1 ${
                  overviewStats.activePendingAdjustmentCount > 0 ? 'text-amber-700' : 'text-slate-900'
                }`}
              >
                {overviewStats.activePendingAdjustmentCount}
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5">Not yet posted to ledger</p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="text-xs text-slate-500">Active unexplained variance</p>
              <p
                className={`text-xl font-mono font-semibold tabular-nums mt-1 ${
                  overviewStats.activeUnexplainedDiffMinor !== 0n ? 'text-rose-700' : 'text-emerald-700'
                }`}
              >
                {formatReconAmountWithSign(
                  formatMinorToDecimal(overviewStats.activeUnexplainedDiffMinor),
                  money,
                )}
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Sum of backend session summaries
              </p>
            </div>
          </div>

          {sessionsTotal > sessions.length && (
            <p className="text-[11px] text-slate-500">
              Showing {sessions.length} of {sessionsTotal} matching sessions. Narrow filters for targeted review.
            </p>
          )}

          {detail && (
            <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-900">
                  Selected Session Snapshot — <span className="font-mono">{detail.session.sessionNumber}</span>
                </h3>
                <button
                  type="button"
                  onClick={() => setSubTab('sessions')}
                  className="text-xs font-medium text-indigo-700 hover:underline"
                >
                  Open full session →
                </button>
              </div>
              <ReconciliationSummaryView session={detail.session} summary={detail.summary} money={money} />
            </section>
          )}

          {/* Recent sessions quick table */}
          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-3 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">Reconciliation Sessions</h3>
              <button
                type="button"
                onClick={() => setSubTab('sessions')}
                className="text-xs font-medium text-indigo-700 hover:underline"
              >
                Manage sessions
              </button>
            </div>
            {loadingSessions ? (
              <p className="p-6 text-xs text-slate-500">Loading reconciliation sessions...</p>
            ) : sessions.length === 0 ? (
              <p className="p-6 text-xs text-slate-500">
                No reconciliation sessions found. Create one in Sessions to begin matching statements.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <tr>
                      <th className="px-4 py-2 text-left font-medium">Session</th>
                      <th className="px-4 py-2 text-left font-medium">Account</th>
                      <th className="px-4 py-2 text-left font-medium">Period</th>
                      <th className="px-4 py-2 text-right font-medium">Statement close</th>
                      <th className="px-4 py-2 text-right font-medium">Book close</th>
                      <th className="px-4 py-2 text-right font-medium">Variance</th>
                      <th className="px-4 py-2 text-left font-medium">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {sessions.slice(0, 15).map((s) => {
                      const sum = summariesBySessionId[s.id];
                      const variance = sum?.unexplainedDifference ?? s.varianceAmount;
                      return (
                        <tr
                          key={s.id}
                          onClick={() => {
                            setSelectedSessionId(s.id);
                            setSubTab('sessions');
                          }}
                          className="cursor-pointer hover:bg-slate-50"
                        >
                          <td className="px-4 py-2.5 font-mono font-medium text-indigo-700 whitespace-nowrap">
                            {s.sessionNumber}
                          </td>
                          <td className="px-4 py-2.5">
                            <span className="font-mono">{s.accountCode}</span> · {s.accountName}
                          </td>
                          <td className="px-4 py-2.5 font-mono whitespace-nowrap">
                            {s.periodStartDate} → {s.periodEndDate}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                            {formatReconAmountWithSign(s.statementClosingBalance, money)}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                            {formatReconAmountWithSign(s.bookClosingBalance, money)}
                          </td>
                          <td
                            className={`px-4 py-2.5 text-right font-mono tabular-nums whitespace-nowrap ${
                              isNonZeroMinor(variance) ? 'text-rose-700 font-medium' : 'text-emerald-700'
                            }`}
                          >
                            {formatReconAmountWithSign(variance, money)}
                          </td>
                          <td className="px-4 py-2.5 whitespace-nowrap">
                            <span
                              className={`px-2 py-0.5 text-[10px] font-medium uppercase rounded border ${getStatusBadgeClass(
                                s.status,
                              )}`}
                            >
                              {labelize(s.status)}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {/* ================= SESSIONS ================= */}
      {subTab === 'sessions' && (
        <div className="space-y-5">
          {showCreateForm && canCreate && (
            <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900">Create Reconciliation Session</h3>
                <button
                  type="button"
                  onClick={() => setShowCreateForm(false)}
                  className="text-xs text-slate-500 hover:text-slate-800"
                >
                  Close
                </button>
              </div>
              <form onSubmit={(e) => void handleCreateSession(e)} className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                <label className="block md:col-span-2">
                  <span className="text-slate-700 font-medium">Financial account</span>
                  <select
                    required
                    value={newAccountId}
                    onChange={(e) => setNewAccountId(e.target.value)}
                    className="mt-1 w-full px-2.5 py-2 border border-slate-300 rounded-md bg-white"
                  >
                    <option value="">Select active account...</option>
                    {activeAccounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.code} — {a.name} ({labelize(a.accountType)} · GL {a.ledgerAccountCode})
                      </option>
                    ))}
                  </select>
                </label>
                <div className="block">
                  <span className="text-slate-700 font-medium">Account currency</span>
                  <p className="mt-1 px-2.5 py-2 border border-slate-200 rounded-md bg-slate-50 font-mono text-slate-700">
                    {selectedCreateAccount ? `Inherited from ${selectedCreateAccount.code} on save` : 'Inherited from account'}
                  </p>
                </div>
                <label className="block">
                  <span className="text-slate-700 font-medium">Period start date</span>
                  <input
                    type="date"
                    required
                    value={newStart}
                    onChange={(e) => setNewStart(e.target.value)}
                    className="mt-1 w-full px-2.5 py-2 border border-slate-300 rounded-md bg-white"
                  />
                </label>
                <label className="block">
                  <span className="text-slate-700 font-medium">Period end date</span>
                  <input
                    type="date"
                    required
                    value={newEnd}
                    onChange={(e) => setNewEnd(e.target.value)}
                    className="mt-1 w-full px-2.5 py-2 border border-slate-300 rounded-md bg-white"
                  />
                </label>
                <label className="block">
                  <span className="text-slate-700 font-medium">Statement source</span>
                  <select
                    value={newSource}
                    onChange={(e) => setNewSource(e.target.value as ReconciliationStatementSource)}
                    className="mt-1 w-full px-2.5 py-2 border border-slate-300 rounded-md bg-white"
                  >
                    {RECONCILIATION_STATEMENT_SOURCES.map((src) => (
                      <option key={src} value={src}>
                        {labelize(src)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block">
                  <span className="text-slate-700 font-medium">Statement opening balance</span>
                  <input
                    type="text"
                    required
                    value={newOpenBal}
                    onChange={(e) => setNewOpenBal(e.target.value)}
                    className="mt-1 w-full px-2.5 py-2 font-mono tabular-nums border border-slate-300 rounded-md"
                  />
                </label>
                <label className="block">
                  <span className="text-slate-700 font-medium">Statement closing balance</span>
                  <input
                    type="text"
                    required
                    value={newCloseBal}
                    onChange={(e) => setNewCloseBal(e.target.value)}
                    className="mt-1 w-full px-2.5 py-2 font-mono tabular-nums border border-slate-300 rounded-md"
                  />
                </label>
                <label className="block">
                  <span className="text-slate-700 font-medium">Statement reference (optional)</span>
                  <input
                    type="text"
                    value={newRef}
                    onChange={(e) => setNewRef(e.target.value)}
                    placeholder="e.g. DBBL-2026-12"
                    className="mt-1 w-full px-2.5 py-2 font-mono border border-slate-300 rounded-md"
                  />
                </label>
                <label className="block md:col-span-3">
                  <span className="text-slate-700 font-medium">Notes (optional)</span>
                  <textarea
                    rows={2}
                    value={newNotes}
                    onChange={(e) => setNewNotes(e.target.value)}
                    className="mt-1 w-full px-2.5 py-2 border border-slate-300 rounded-md"
                  />
                </label>
                <div className="md:col-span-3 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowCreateForm(false)}
                    className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={working}
                    className="px-4 py-2 text-xs font-medium text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 rounded-md"
                  >
                    {working ? 'Creating...' : 'Create session'}
                  </button>
                </div>
              </form>
            </section>
          )}

          {/* Sessions table */}
          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-3 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">All Sessions ({sessionsTotal})</h3>
            </div>
            {loadingSessions ? (
              <p className="p-6 text-xs text-slate-500">Loading sessions...</p>
            ) : sessions.length === 0 ? (
              <p className="p-6 text-xs text-slate-500">No reconciliation sessions match the current filters.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <tr>
                      <th className="px-4 py-2 text-left font-medium">Session #</th>
                      <th className="px-4 py-2 text-left font-medium">Account</th>
                      <th className="px-4 py-2 text-left font-medium">Period</th>
                      <th className="px-4 py-2 text-left font-medium">Source</th>
                      <th className="px-4 py-2 text-right font-medium">Stmt close</th>
                      <th className="px-4 py-2 text-right font-medium">Book close</th>
                      <th className="px-4 py-2 text-left font-medium">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {sessions.map((s) => (
                      <tr
                        key={s.id}
                        onClick={() => setSelectedSessionId(s.id)}
                        className={`cursor-pointer ${
                          s.id === selectedSessionId ? 'bg-indigo-50' : 'hover:bg-slate-50'
                        }`}
                      >
                        <td className="px-4 py-2.5 font-mono font-medium text-indigo-700 whitespace-nowrap">
                          {s.sessionNumber}
                        </td>
                        <td className="px-4 py-2.5">
                          <span className="font-mono">{s.accountCode}</span> · {s.accountName}
                        </td>
                        <td className="px-4 py-2.5 font-mono whitespace-nowrap">
                          {s.periodStartDate} → {s.periodEndDate}
                        </td>
                        <td className="px-4 py-2.5 whitespace-nowrap">{labelize(s.statementSource)}</td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                          {formatReconAmountWithSign(s.statementClosingBalance, money)}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                          {formatReconAmountWithSign(s.bookClosingBalance, money)}
                        </td>
                        <td className="px-4 py-2.5 whitespace-nowrap">
                          <span
                            className={`px-2 py-0.5 text-[10px] font-medium uppercase rounded border ${getStatusBadgeClass(
                              s.status,
                            )}`}
                          >
                            {labelize(s.status)}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Session detail workspace */}
          {loadingDetail && (
            <p className="text-xs text-slate-500">Loading selected reconciliation session...</p>
          )}
          {!loadingDetail && detail && actions && (
            <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-base font-semibold font-mono text-slate-900">
                      {detail.session.sessionNumber}
                    </h3>
                    <span
                      className={`px-2 py-0.5 text-[10px] font-medium uppercase rounded border ${getStatusBadgeClass(
                        detail.session.status,
                      )}`}
                    >
                      {labelize(detail.session.status)}
                    </span>
                    <span className="text-xs text-slate-500 font-mono">v{detail.session.version}</span>
                  </div>
                  <p className="text-xs text-slate-600 mt-1">
                    {detail.session.accountCode} · {detail.session.accountName} ·{' '}
                    <span className="font-mono">
                      {detail.session.periodStartDate} to {detail.session.periodEndDate}
                    </span>{' '}
                    · {detail.session.currencyCode}
                  </p>
                  {detail.session.notes && (
                    <p className="text-xs text-slate-500 mt-1">{detail.session.notes}</p>
                  )}
                </div>

                {/* Lifecycle actions */}
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  {actions.canSubmit && (
                    <button
                      type="button"
                      onClick={() => {
                        setLifecycleModal({ kind: 'submit' });
                        setLifecycleReason('');
                      }}
                      className="px-3 py-1.5 font-medium text-white bg-indigo-600 hover:bg-indigo-700 rounded-md whitespace-nowrap"
                    >
                      Submit for approval
                    </button>
                  )}
                  {detail.session.status === 'in_review' && actions.isSubmitterSelf && (
                    <span className="text-amber-700 font-medium">
                      You submitted this session. A second checker must approve or reject.
                    </span>
                  )}
                  {actions.canApproveSession && (
                    <button
                      type="button"
                      onClick={() => {
                        setLifecycleModal({ kind: 'approve' });
                        setLifecycleReason('');
                      }}
                      className="px-3 py-1.5 font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-md whitespace-nowrap"
                    >
                      Approve
                    </button>
                  )}
                  {actions.canRejectSession && (
                    <button
                      type="button"
                      onClick={() => {
                        setLifecycleModal({ kind: 'reject' });
                        setLifecycleReason('');
                      }}
                      className="px-3 py-1.5 font-medium text-white bg-rose-700 hover:bg-rose-800 rounded-md whitespace-nowrap"
                    >
                      Reject
                    </button>
                  )}
                  {actions.canComplete && (
                    <button
                      type="button"
                      onClick={() => {
                        setLifecycleModal({ kind: 'complete' });
                        setLifecycleReason('');
                      }}
                      className="px-3 py-1.5 font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-md whitespace-nowrap"
                    >
                      Complete & lock
                    </button>
                  )}
                  {actions.canRequestReopen && (
                    <button
                      type="button"
                      onClick={() => {
                        setLifecycleModal({ kind: 'reopen' });
                        setLifecycleReason('');
                      }}
                      className="px-3 py-1.5 font-medium text-purple-800 bg-purple-50 border border-purple-200 hover:bg-purple-100 rounded-md whitespace-nowrap"
                    >
                      Request reopen
                    </button>
                  )}
                  {actions.canCancel && (
                    <button
                      type="button"
                      onClick={() => {
                        setLifecycleModal({ kind: 'cancel' });
                        setLifecycleReason('');
                      }}
                      className="px-3 py-1.5 font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap"
                    >
                      Cancel session
                    </button>
                  )}
                </div>
              </div>

              <ReconciliationSummaryView session={detail.session} summary={detail.summary} money={money} />

              {/* Evidence attachments */}
              <div className="pt-3 border-t border-slate-200 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
                    <Paperclip className="w-4 h-4 text-slate-500" aria-hidden="true" />
                    Statement Evidence Attachments ({detail.attachments.length})
                  </h4>
                  <span className="text-[11px] text-slate-500">PDF, CSV, JPG, PNG, WebP · max 8 MB</span>
                </div>

                {actions.canUploadAttachment && (
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <input
                      type="text"
                      value={attDesc}
                      onChange={(e) => setAttDesc(e.target.value)}
                      placeholder="Optional description (e.g. Signed bank statement PDF)"
                      className="flex-1 min-w-[200px] px-2.5 py-1.5 border border-slate-300 rounded-md"
                    />
                    <label className="inline-flex items-center gap-1.5 px-3 py-1.5 font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer whitespace-nowrap">
                      <span>{attUploading ? 'Uploading...' : 'Upload file'}</span>
                      <input
                        type="file"
                        className="sr-only"
                        accept=".pdf,.csv,.jpg,.jpeg,.png,.webp"
                        disabled={attUploading}
                        onChange={(e) => void handleUploadEvidence(e)}
                      />
                    </label>
                  </div>
                )}

                {detail.attachments.length === 0 ? (
                  <p className="text-xs text-slate-500">No statement evidence files uploaded yet.</p>
                ) : (
                  <ul className="divide-y divide-slate-200 border border-slate-200 rounded-md">
                    {detail.attachments.map((att) => (
                      <li key={att.id} className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="min-w-0">
                          <p className="font-medium text-slate-900 truncate">{att.originalFilename}</p>
                          <p className="text-[11px] text-slate-500 font-mono">
                            {formatFileSize(att.fileSizeBytes)} · {att.mimeType} · SHA-256{' '}
                            {att.checksumSha256.slice(0, 12)}…
                            {att.description ? ` · ${att.description}` : ''}
                          </p>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => void handleDownloadEvidence(att.id, att.originalFilename)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-slate-700 bg-white border border-slate-300 rounded hover:bg-slate-50"
                          >
                            <Download className="w-3 h-3" aria-hidden="true" />
                            Download
                          </button>
                          {actions.canArchiveAttachment && (
                            <button
                              type="button"
                              disabled={working}
                              onClick={() => void handleArchiveEvidence(att.id, att.originalFilename)}
                              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-rose-700 bg-white border border-rose-200 rounded hover:bg-rose-50 disabled:opacity-50"
                            >
                              <Trash2 className="w-3 h-3" aria-hidden="true" />
                              Archive
                            </button>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </section>
          )}
        </div>
      )}

      {/* ================= STATEMENT IMPORTS ================= */}
      {subTab === 'imports' &&
        (detail && actions ? (
          <ReconciliationCsvPanel
            detail={detail}
            canImport={actions.canImport}
            today={today}
            money={money}
            onChanged={refreshAfterChange}
          />
        ) : (
          noSessionSelectedPrompt
        ))}

      {/* ================= TRANSACTION MATCHING ================= */}
      {subTab === 'matching' &&
        (detail && actions ? (
          <ReconciliationMatchingPanel
            detail={detail}
            matches={matches}
            canMatch={actions.canMatch}
            canUnmatch={actions.canUnmatch}
            money={money}
            onChanged={refreshAfterChange}
          />
        ) : (
          noSessionSelectedPrompt
        ))}

      {/* ================= ADJUSTMENTS ================= */}
      {subTab === 'adjustments' &&
        (detail && actions ? (
          <ReconciliationAdjustmentsPanel
            currentUser={currentUser}
            detail={detail}
            ledgerAccounts={ledgerAccounts}
            canPropose={actions.canProposeAdjustment}
            today={today}
            money={money}
            onChanged={refreshAfterChange}
          />
        ) : (
          noSessionSelectedPrompt
        ))}

      {/* ================= SHARED APPROVAL QUEUE ================= */}
      {subTab === 'approvals' && canViewApprovalsQueue && (
        <div className="space-y-3">
          <div className="bg-slate-50 border border-slate-200 rounded-md px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
            <span>
              Using the shared Finance Approval Queue for reconciliation adjustments, completions, and reopen requests.
            </span>
            {onOpenSharedApprovals && (
              <button
                type="button"
                onClick={onOpenSharedApprovals}
                className="font-medium text-indigo-700 hover:underline whitespace-nowrap"
              >
                Open Approvals tab
              </button>
            )}
          </div>
          <ApprovalsPanel
            currentUser={currentUser}
            canDecide={
              currentUser.role === 'admin' ||
              canApprove ||
              canReopen ||
              currentUser.permissions.includes('finance.approvals.decide') ||
              approvals.some((a) =>
                canDecideApprovalUi(
                  {
                    status: a.status as 'pending',
                    requestedBy: a.requestedBy,
                    requiredPermission: 'finance.reconciliation.approve',
                    requestType: a.requestType as 'reconciliation_completion',
                  },
                  currentUser,
                ),
              )
            }
            canRequest={canSubmit || canAdjust || canReopen}
            money={money}
          />
        </div>
      )}

      {/* ================= HISTORY ================= */}
      {subTab === 'history' &&
        (detail ? (
          <ReconciliationHistoryPanel detail={detail} matches={matches} approvals={approvals} />
        ) : (
          noSessionSelectedPrompt
        ))}

      {/* Lifecycle confirmation modal */}
      {lifecycleModal && detail && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="recon-lifecycle-title"
          className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4"
        >
          <form
            onSubmit={(e) => void handleLifecycleConfirm(e)}
            className="bg-white border border-slate-200 rounded-lg p-6 w-full max-w-md space-y-4"
          >
            <h4 id="recon-lifecycle-title" className="text-base font-semibold text-slate-900">
              {lifecycleModal.kind === 'submit' && 'Submit session for approval'}
              {lifecycleModal.kind === 'approve' && 'Approve reconciliation session'}
              {lifecycleModal.kind === 'reject' && 'Reject reconciliation session'}
              {lifecycleModal.kind === 'complete' && 'Complete & lock reconciliation session'}
              {lifecycleModal.kind === 'reopen' && 'Request controlled reopen'}
              {lifecycleModal.kind === 'cancel' && 'Cancel reconciliation session'}
            </h4>
            <p className="text-xs text-slate-600">
              Session <span className="font-mono font-semibold">{detail.session.sessionNumber}</span> ·
              Unexplained variance:{' '}
              <span className="font-mono">
                {formatReconAmountWithSign(detail.summary.unexplainedDifference, money)}
              </span>
            </p>
            {lifecycleModal.kind === 'reopen' && (
              <p className="text-xs text-purple-900 bg-purple-50 border border-purple-200 rounded-md p-2.5">
                Reopening preserves the completed version snapshot and audit trail. A distinct checker with{' '}
                <span className="font-mono">finance.reconciliation.reopen</span> must approve this request in the Approval Queue.
              </p>
            )}
            {lifecycleModal.kind === 'complete' && (
              <p className="text-xs text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-md p-2.5">
                Completing locks statement items, matches, and balances as read-only for audit preservation.
              </p>
            )}
            <label className="block text-xs">
              <span className="font-medium text-slate-700">
                {lifecycleModal.kind === 'reject' ||
                lifecycleModal.kind === 'cancel' ||
                lifecycleModal.kind === 'reopen'
                  ? 'Mandatory reason'
                  : 'Notes (optional)'}
              </span>
              <textarea
                rows={3}
                required={
                  lifecycleModal.kind === 'reject' ||
                  lifecycleModal.kind === 'cancel' ||
                  lifecycleModal.kind === 'reopen'
                }
                value={lifecycleReason}
                onChange={(e) => setLifecycleReason(e.target.value)}
                className="mt-1 w-full px-3 py-2 border border-slate-300 rounded-md"
              />
            </label>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={working}
                onClick={() => setLifecycleModal(null)}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={working}
                className={`px-4 py-1.5 text-xs font-medium text-white rounded-md disabled:opacity-50 ${
                  lifecycleModal.kind === 'reject' || lifecycleModal.kind === 'cancel'
                    ? 'bg-rose-700 hover:bg-rose-800'
                    : lifecycleModal.kind === 'approve' || lifecycleModal.kind === 'complete'
                      ? 'bg-emerald-700 hover:bg-emerald-800'
                      : 'bg-indigo-600 hover:bg-indigo-700'
                }`}
              >
                {working ? 'Processing...' : 'Confirm'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
