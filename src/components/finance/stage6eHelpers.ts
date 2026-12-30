import type { AuthenticatedUser } from '../../../shared/schemas/auth.ts';
import { formatMinorToDecimal, parseMoneyToMinor } from './financeCalculations.ts';
import { formatFileSize } from './stage6dHelpers.ts';
import {
  labelize,
  type LedgerAccountItem,
  type ReconAdjustmentDirectionDto,
  type ReconAdjustmentTypeDto,
  type ReconApprovalHistoryItemDto,
  type ReconMatchHistoryItemDto,
  type ReconSessionDetailDto,
  type ReconSessionListItemDto,
  type ReconSessionStatusDto,
  type ReconSummaryDto,
  type ReconTimelineEventDto,
} from './types.ts';

export const STAGE6E_UI_PERMISSIONS = [
  'finance.reconciliation.read',
  'finance.reconciliation.create',
  'finance.reconciliation.import',
  'finance.reconciliation.match',
  'finance.reconciliation.submit',
  'finance.reconciliation.approve',
  'finance.reconciliation.adjust',
  'finance.reconciliation.complete',
  'finance.reconciliation.reopen',
] as const;

export type Stage6eUiPermission = (typeof STAGE6E_UI_PERMISSIONS)[number];

/**
 * Exact granular Stage 6E reconciliation permission check mirroring the backend.
 * - student and parent accounts are unconditionally denied.
 * - admin retains full permission (maker/checker non-self-approval enforced separately).
 * - NO silent fallback permissions (e.g., finance.manage never grants approve, complete, or reopen).
 */
export function hasStage6ePermissionUi(
  user: AuthenticatedUser,
  permission: Stage6eUiPermission,
): boolean {
  if (user.role === 'student' || user.role === 'parent') return false;
  if (user.role === 'admin') return true;
  return user.permissions.includes(permission);
}

export const RECON_MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024; // 8 MB — matches backend & migration 017
export const RECON_MAX_CSV_BYTES = 2 * 1024 * 1024; // 2 MB — matches backend schema

export const RECON_ALLOWED_ATTACHMENT_MIMES = [
  'application/pdf',
  'text/csv',
  'application/csv',
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;

export type ReconAllowedAttachmentMime = (typeof RECON_ALLOWED_ATTACHMENT_MIMES)[number];

const RECON_MIME_EXTENSIONS: Readonly<Record<ReconAllowedAttachmentMime, ReadonlyArray<string>>> = {
  'application/pdf': ['.pdf'],
  'text/csv': ['.csv'],
  'application/csv': ['.csv'],
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/png': ['.png'],
  'image/webp': ['.webp'],
};

/**
 * Normalizes browser-reported MIME type strictly when needed for .csv files.
 * Browsers on Windows/macOS sometimes report CSV as '' or 'application/vnd.ms-excel'.
 * Backend still performs authoritative content & magic-byte validation.
 */
export function resolveReconAttachmentMime(file: { name: string; type: string }): string {
  const mime = file.type.trim().toLowerCase();
  const lowerName = file.name.trim().toLowerCase();
  if (
    lowerName.endsWith('.csv') &&
    (mime === '' || mime === 'application/vnd.ms-excel' || mime === 'text/plain')
  ) {
    return 'text/csv';
  }
  return mime;
}

export function validateReconAttachmentFileMeta(file: {
  name: string;
  type: string;
  size: number;
}): string | null {
  if (!file.name.trim()) return 'Selected file has an invalid filename.';
  if (file.size <= 0) return 'Selected file is empty.';
  if (file.size > RECON_MAX_ATTACHMENT_BYTES) {
    return `File exceeds the maximum allowed size of 8 MB (selected: ${formatFileSize(file.size)}).`;
  }
  const mime = resolveReconAttachmentMime(file);
  if (!(RECON_ALLOWED_ATTACHMENT_MIMES as ReadonlyArray<string>).includes(mime)) {
    return 'Only PDF, CSV, JPEG, PNG, and WebP files are permitted.';
  }
  const lowerName = file.name.trim().toLowerCase();
  const allowedExts = RECON_MIME_EXTENSIONS[mime as ReconAllowedAttachmentMime];
  if (!allowedExts.some((ext) => lowerName.endsWith(ext))) {
    return `File extension does not match file type (${mime}). Allowed: ${allowedExts.join(', ')}.`;
  }
  return null;
}

export function validateReconCsvFileMeta(file: {
  name: string;
  type: string;
  size: number;
}): string | null {
  if (!file.name.trim()) return 'Select a CSV statement file.';
  if (!file.name.trim().toLowerCase().endsWith('.csv')) {
    return 'Only .csv statement files can be previewed and imported here.';
  }
  if (file.size <= 0) return 'Selected CSV file is empty.';
  if (file.size > RECON_MAX_CSV_BYTES) {
    return `CSV file exceeds the 2 MB import limit (selected: ${formatFileSize(file.size)}).`;
  }
  return null;
}

export function isReconSessionEditable(status: ReconSessionStatusDto): boolean {
  return status === 'draft' || status === 'reopened';
}

export interface ReconSessionActionVisibility {
  canEdit: boolean;
  canImport: boolean;
  canUploadAttachment: boolean;
  canArchiveAttachment: boolean;
  canMatch: boolean;
  canUnmatch: boolean;
  canProposeAdjustment: boolean;
  canApproveAdjustment: boolean;
  canSubmit: boolean;
  canApproveSession: boolean;
  canRejectSession: boolean;
  canComplete: boolean;
  canRequestReopen: boolean;
  canCancel: boolean;
  isSubmitterSelf: boolean;
}

export function getReconSessionAvailableActions(
  session: Pick<ReconSessionListItemDto, 'status' | 'submittedBy' | 'createdBy'>,
  summary: Pick<ReconSummaryDto, 'canComplete'> | null,
  user: AuthenticatedUser,
): ReconSessionActionVisibility {
  const editable = isReconSessionEditable(session.status);
  const isSubmitterSelf = Boolean(session.submittedBy && session.submittedBy === user.id);

  const canCreate = hasStage6ePermissionUi(user, 'finance.reconciliation.create');
  const canImportPerm = hasStage6ePermissionUi(user, 'finance.reconciliation.import');
  const canMatchPerm = hasStage6ePermissionUi(user, 'finance.reconciliation.match');
  const canAdjustPerm = hasStage6ePermissionUi(user, 'finance.reconciliation.adjust');
  const canSubmitPerm = hasStage6ePermissionUi(user, 'finance.reconciliation.submit');
  const canApprovePerm = hasStage6ePermissionUi(user, 'finance.reconciliation.approve');
  const canCompletePerm = hasStage6ePermissionUi(user, 'finance.reconciliation.complete');
  const canReopenPerm = hasStage6ePermissionUi(user, 'finance.reconciliation.reopen');

  return {
    canEdit: editable && canCreate,
    canImport: editable && canImportPerm,
    canUploadAttachment: editable && (canImportPerm || canCreate),
    canArchiveAttachment: editable && canImportPerm,
    canMatch: editable && canMatchPerm,
    canUnmatch: editable && canMatchPerm,
    canProposeAdjustment: editable && canAdjustPerm,
    canApproveAdjustment: editable && canApprovePerm,
    canSubmit: editable && canSubmitPerm && Boolean(summary?.canComplete),
    canApproveSession: session.status === 'in_review' && canApprovePerm && !isSubmitterSelf,
    canRejectSession: session.status === 'in_review' && canApprovePerm && !isSubmitterSelf,
    canComplete: session.status === 'approved' && canCompletePerm && Boolean(summary?.canComplete),
    canRequestReopen: session.status === 'completed' && canReopenPerm,
    canCancel: editable && canCreate,
    isSubmitterSelf,
  };
}

export function canDecideReconAdjustmentUi(
  adjustment: { status: string; requestedBy: string },
  sessionStatus: ReconSessionStatusDto,
  user: AuthenticatedUser,
): boolean {
  if (!isReconSessionEditable(sessionStatus)) return false;
  if (adjustment.status !== 'pending_approval') return false;
  if (adjustment.requestedBy === user.id) return false;
  return hasStage6ePermissionUi(user, 'finance.reconciliation.approve');
}

function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value.trim())) return false;
  const [y, m, d] = value.trim().split('-').map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d!));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m! - 1 && dt.getUTCDate() === d;
}

export function parseSignedMoneyToMinorUi(raw: string): bigint | null {
  const trimmed = raw.trim().replace(/,/g, '');
  if (!trimmed) return null;
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(trimmed)) return null;
  const neg = trimmed.startsWith('-');
  const abs = neg ? trimmed.slice(1) : trimmed;
  const minor = parseMoneyToMinor(abs);
  if (minor === null) return null;
  return neg ? -minor : minor;
}

export function validateCreateReconSessionInput(input: {
  financialAccountId: string;
  periodStartDate: string;
  periodEndDate: string;
  statementOpeningBalance: string;
  statementClosingBalance: string;
}): string | null {
  if (!input.financialAccountId) return 'Select an active financial account.';
  if (!isIsoDate(input.periodStartDate)) return 'Enter a valid period start date (YYYY-MM-DD).';
  if (!isIsoDate(input.periodEndDate)) return 'Enter a valid period end date (YYYY-MM-DD).';
  if (input.periodEndDate < input.periodStartDate) {
    return 'Period end date must be on or after the period start date.';
  }
  if (parseSignedMoneyToMinorUi(input.statementOpeningBalance) === null) {
    return 'Enter a valid statement opening balance (up to 2 decimal places).';
  }
  if (parseSignedMoneyToMinorUi(input.statementClosingBalance) === null) {
    return 'Enter a valid statement closing balance (up to 2 decimal places).';
  }
  return null;
}

export function validateManualStatementItemInput(input: {
  statementDate: string;
  description: string;
  signedAmount: string;
  runningBalance?: string;
}): string | null {
  if (!isIsoDate(input.statementDate)) return 'Enter a valid statement date (YYYY-MM-DD).';
  if (input.description.trim().length < 2) return 'Enter a statement line description (min 2 characters).';
  const minor = parseSignedMoneyToMinorUi(input.signedAmount);
  if (minor === null || minor === 0n) {
    return 'Enter a non-zero signed amount (use negative for debits/outflows).';
  }
  if (input.runningBalance && input.runningBalance.trim().length > 0) {
    if (parseSignedMoneyToMinorUi(input.runningBalance) === null) {
      return 'Running balance must be a valid amount with up to 2 decimal places.';
    }
  }
  return null;
}

export function validateReconMatchInput(params: {
  statementItem: { id: string; signedAmount: string; matchStatus: string };
  bookTransaction: { id: string; amount: string };
}): string | null {
  if (params.statementItem.matchStatus === 'matched') {
    return 'This statement item is already matched.';
  }
  if (params.statementItem.matchStatus === 'adjusted') {
    return 'This statement item has already been resolved by a posted adjustment.';
  }
  const stmtMinor = parseSignedMoneyToMinorUi(params.statementItem.signedAmount);
  const bookMinor = parseSignedMoneyToMinorUi(params.bookTransaction.amount);
  if (stmtMinor === null || bookMinor === null) {
    return 'Unable to compare transaction amounts.';
  }
  if (stmtMinor !== bookMinor) {
    return `Amounts must match exactly (statement ${formatMinorToDecimal(stmtMinor)} vs book ${formatMinorToDecimal(bookMinor)}). Use a reconciliation adjustment for differences or charges.`;
  }
  return null;
}

export function validateUnmatchReason(reason: string): string | null {
  if (reason.trim().length < 3) {
    return 'Provide a mandatory unmatch reason (minimum 3 characters).';
  }
  return null;
}

export function validateReopenReason(reason: string): string | null {
  if (reason.trim().length < 3) {
    return 'Provide a documented reopen reason (minimum 3 characters).';
  }
  return null;
}

export const ADJUSTMENT_TYPE_DEFAULT_DIRECTION: Readonly<
  Record<ReconAdjustmentTypeDto, ReconAdjustmentDirectionDto | null>
> = {
  bank_charge: 'outflow',
  interest_income: 'inflow',
  cash_shortage: 'outflow',
  cash_overage: 'inflow',
  timing_correction: null,
  opening_balance_correction: null,
  other: null,
};

export function filterEligibleAdjustmentLedgerAccounts(
  accounts: ReadonlyArray<LedgerAccountItem>,
  adjustmentType: ReconAdjustmentTypeDto,
  excludedLedgerAccountId?: string | null,
): LedgerAccountItem[] {
  return accounts.filter((a) => {
    if (!a.isActive || a.isControlAccount) return false;
    if (excludedLedgerAccountId && a.id === excludedLedgerAccountId) return false;
    switch (adjustmentType) {
      case 'bank_charge':
        return a.accountType === 'expense' && a.code !== '5800';
      case 'interest_income':
        return a.accountType === 'revenue' && a.code !== '5800';
      case 'cash_shortage':
        return a.accountType === 'expense' || a.accountType === 'asset';
      case 'cash_overage':
        return a.accountType === 'revenue' || a.accountType === 'liability';
      default:
        return true;
    }
  });
}

export function validateReconAdjustmentInput(
  input: {
    adjustmentType: ReconAdjustmentTypeDto;
    direction: ReconAdjustmentDirectionDto;
    amount: string;
    counterpartLedgerAccountId: string;
    adjustmentDate: string;
    description: string;
  },
  counterpart?: LedgerAccountItem | null,
): string | null {
  const minor = parseMoneyToMinor(input.amount);
  if (minor === null || minor <= 0n) {
    return 'Enter an adjustment amount greater than zero (up to 2 decimal places).';
  }
  if (!isIsoDate(input.adjustmentDate)) {
    return 'Enter a valid adjustment date (YYYY-MM-DD).';
  }
  if (input.description.trim().length < 3) {
    return 'Provide a clear adjustment description (minimum 3 characters).';
  }
  if (!input.counterpartLedgerAccountId) {
    return 'Select an active counterpart ledger account.';
  }
  const requiredDir = ADJUSTMENT_TYPE_DEFAULT_DIRECTION[input.adjustmentType];
  if (requiredDir && input.direction !== requiredDir) {
    return `${labelize(input.adjustmentType)} adjustments must use direction '${requiredDir}'.`;
  }
  if (counterpart) {
    if (!counterpart.isActive) return `Ledger account ${counterpart.code} is inactive.`;
    if (counterpart.isControlAccount) {
      return `Control account ${counterpart.code} cannot be used for a reconciliation adjustment.`;
    }
    if (input.adjustmentType === 'bank_charge') {
      if (counterpart.accountType !== 'expense') {
        return 'Bank charge adjustments must post to an active expense ledger account.';
      }
      if (counterpart.code === '5800') {
        return 'Bank charges must use a dedicated bank charges expense account, not 5800 Reconciliation Variance.';
      }
    }
    if (input.adjustmentType === 'interest_income') {
      if (counterpart.accountType !== 'revenue') {
        return 'Interest income adjustments must post to an active revenue ledger account.';
      }
      if (counterpart.code === '5800') {
        return 'Interest income must post to a revenue account, not 5800 Reconciliation Variance.';
      }
    }
    if (
      input.adjustmentType === 'cash_shortage' &&
      counterpart.accountType !== 'expense' &&
      counterpart.accountType !== 'asset'
    ) {
      return 'Cash shortage adjustments must post to an expense or asset account.';
    }
    if (
      input.adjustmentType === 'cash_overage' &&
      counterpart.accountType !== 'revenue' &&
      counterpart.accountType !== 'liability'
    ) {
      return 'Cash overage adjustments must post to a revenue or liability account.';
    }
  }
  return null;
}

export function formatReconAmountWithSign(
  raw: string | null | undefined,
  moneyFn: (val: number | string) => string,
): string {
  if (raw === null || raw === undefined || raw.trim() === '') return '—';
  const minor = parseSignedMoneyToMinorUi(raw);
  if (minor === null) return raw;
  const absFormatted = moneyFn(formatMinorToDecimal(minor < 0n ? -minor : minor));
  return minor < 0n ? `-${absFormatted}` : absFormatted;
}

export function isNonZeroMinor(raw: string | null | undefined): boolean {
  if (!raw) return false;
  const minor = parseSignedMoneyToMinorUi(raw);
  return minor !== null && minor !== 0n;
}

export interface ReconOverviewStats {
  totalLoaded: number;
  draftCount: number;
  inReviewCount: number;
  approvedCount: number;
  completedCount: number;
  reopenedCount: number;
  cancelledCount: number;
  activeUnmatchedStatementCount: number;
  activeUnmatchedBookCount: number;
  activePendingAdjustmentCount: number;
  activeUnexplainedDiffMinor: bigint;
  summariesLoadedCount: number;
}

/**
 * Aggregates ONLY backend-returned session statuses and backend-calculated summary fields.
 * Never independently calculates book balances or statement balances in the browser.
 */
export function computeReconOverviewStats(
  sessions: ReadonlyArray<ReconSessionListItemDto>,
  summariesBySessionId: Readonly<Record<string, ReconSummaryDto>>,
): ReconOverviewStats {
  const stats: ReconOverviewStats = {
    totalLoaded: sessions.length,
    draftCount: 0,
    inReviewCount: 0,
    approvedCount: 0,
    completedCount: 0,
    reopenedCount: 0,
    cancelledCount: 0,
    activeUnmatchedStatementCount: 0,
    activeUnmatchedBookCount: 0,
    activePendingAdjustmentCount: 0,
    activeUnexplainedDiffMinor: 0n,
    summariesLoadedCount: 0,
  };

  for (const s of sessions) {
    if (s.status === 'draft') stats.draftCount += 1;
    else if (s.status === 'in_review') stats.inReviewCount += 1;
    else if (s.status === 'approved') stats.approvedCount += 1;
    else if (s.status === 'completed') stats.completedCount += 1;
    else if (s.status === 'reopened') stats.reopenedCount += 1;
    else if (s.status === 'cancelled') stats.cancelledCount += 1;

    if (s.status !== 'cancelled' && s.status !== 'completed') {
      const summary = summariesBySessionId[s.id];
      if (summary) {
        stats.summariesLoadedCount += 1;
        stats.activeUnmatchedStatementCount += summary.unmatchedStatementCount;
        stats.activeUnmatchedBookCount += summary.unmatchedBookCount;
        stats.activePendingAdjustmentCount += summary.pendingAdjustmentCount;
        const diff = parseSignedMoneyToMinorUi(summary.unexplainedDifference);
        if (diff !== null) stats.activeUnexplainedDiffMinor += diff;
      }
    }
  }
  return stats;
}

/**
 * Builds an immutable chronological audit timeline strictly from real API records.
 * Never invents events or timestamps.
 */
export function buildReconciliationAuditTimeline(
  detail: ReconSessionDetailDto,
  matches: ReadonlyArray<ReconMatchHistoryItemDto>,
  approvals: ReadonlyArray<ReconApprovalHistoryItemDto>,
): ReconTimelineEventDto[] {
  const events: ReconTimelineEventDto[] = [];
  const s = detail.session;

  events.push({
    id: `session-created-${s.id}`,
    timestamp: s.createdAt,
    category: 'session',
    title: `Session ${s.sessionNumber} created`,
    detail: `Account ${s.accountCode} · Period ${s.periodStartDate} to ${s.periodEndDate} · Statement closing ${s.statementClosingBalance} · Book closing ${s.bookClosingBalance}`,
    actor: s.createdBy,
    status: 'draft',
  });

  if (s.submittedAt) {
    events.push({
      id: `session-submitted-${s.id}-${s.submittedAt}`,
      timestamp: s.submittedAt,
      category: 'session',
      title: 'Session submitted for checker review',
      detail: `Version ${s.version} moved to In Review`,
      actor: s.submittedBy,
      status: 'in_review',
    });
  }
  if (s.approvedAt) {
    events.push({
      id: `session-approved-${s.id}-${s.approvedAt}`,
      timestamp: s.approvedAt,
      category: 'session',
      title: 'Session approved by checker',
      detail: `Version ${s.version} approved for completion`,
      actor: s.approvedBy,
      status: 'approved',
    });
  }
  if (s.completedAt) {
    events.push({
      id: `session-completed-${s.id}-${s.completedAt}`,
      timestamp: s.completedAt,
      category: 'session',
      title: 'Session completed and locked',
      detail: `Adjusted statement ${s.adjustedStatementBalance ?? '—'} · Adjusted book ${s.adjustedBookBalance ?? '—'} · Variance ${s.varianceAmount ?? '0.00'}`,
      actor: s.completedBy,
      status: 'completed',
    });
  }
  if (s.reopenedAt) {
    events.push({
      id: `session-reopened-${s.id}-${s.reopenedAt}`,
      timestamp: s.reopenedAt,
      category: 'session',
      title: `Session reopened (version ${s.version})`,
      detail: s.reopenReason ? `Reason: ${s.reopenReason}` : 'Controlled reopen executed',
      actor: s.reopenedBy,
      status: 'reopened',
    });
  }

  for (const att of detail.attachments) {
    events.push({
      id: `att-${att.id}`,
      timestamp: att.createdAt,
      category: 'attachment',
      title: `Statement evidence uploaded`,
      detail: `${att.originalFilename} (${formatFileSize(att.fileSizeBytes)}) · SHA-256 ${att.checksumSha256.slice(0, 12)}…`,
      actor: att.uploadedBy,
      status: null,
    });
  }

  for (const item of detail.statementItems) {
    events.push({
      id: `stmt-${item.id}`,
      timestamp: item.createdAt,
      category: 'statement',
      title: item.entrySource === 'csv_import' ? 'CSV statement line imported' : 'Manual statement line added',
      detail: `${item.statementDate} · ${item.description} · ${item.signedAmount}${item.externalReference ? ` · Ref ${item.externalReference}` : ''}`,
      actor: null,
      status: item.matchStatus,
    });
  }

  for (const m of matches) {
    events.push({
      id: `match-${m.id}`,
      timestamp: m.matchedAt,
      category: 'match',
      title: `Transaction matched (${labelize(m.matchMethod)})`,
      detail: `Statement ${m.statementItemId.slice(0, 8)} ↔ Book ${m.accountTransactionId.slice(0, 8)}${m.matchReason ? ` · ${m.matchReason}` : ''}`,
      actor: m.matchedBy,
      status: 'matched',
    });
    if (m.unmatchedAt) {
      events.push({
        id: `unmatch-${m.id}`,
        timestamp: m.unmatchedAt,
        category: 'match',
        title: 'Match reversed (unmatched)',
        detail: `Reason: ${m.unmatchReason ?? 'No reason recorded'}`,
        actor: m.unmatchedBy,
        status: 'unmatched',
      });
    }
  }

  for (const adj of detail.adjustments) {
    events.push({
      id: `adj-req-${adj.id}`,
      timestamp: adj.requestedAt,
      category: 'adjustment',
      title: `Adjustment requested: ${labelize(adj.adjustmentType)}`,
      detail: `${labelize(adj.direction)} ${adj.amount} · Counterpart ${adj.counterpartCode} (${adj.counterpartName}) · ${adj.description}`,
      actor: adj.requestedBy,
      status: adj.status,
    });
    if (adj.postedAt) {
      events.push({
        id: `adj-post-${adj.id}`,
        timestamp: adj.postedAt,
        category: 'adjustment',
        title: `Adjustment posted to ledger`,
        detail: `${labelize(adj.adjustmentType)} ${adj.signedAmount} · Journal ${adj.journalEntryId ? adj.journalEntryId.slice(0, 8) : 'linked'}`,
        actor: adj.approvedBy,
        status: 'posted',
      });
    } else if (adj.approvedAt && adj.status === 'rejected') {
      events.push({
        id: `adj-rej-${adj.id}`,
        timestamp: adj.approvedAt,
        category: 'adjustment',
        title: `Adjustment rejected`,
        detail: `${labelize(adj.adjustmentType)} ${adj.amount} · ${adj.description}`,
        actor: adj.approvedBy,
        status: 'rejected',
      });
    }
  }

  for (const ap of approvals) {
    events.push({
      id: `ap-req-${ap.id}`,
      timestamp: ap.requestedAt,
      category: 'approval',
      title: `${ap.requestNumber} · ${labelize(ap.requestType)} requested`,
      detail: ap.reason,
      actor: ap.requestedBy,
      status: ap.status,
    });
    if (ap.decidedAt) {
      events.push({
        id: `ap-dec-${ap.id}`,
        timestamp: ap.decidedAt,
        category: 'approval',
        title: `${ap.requestNumber} · ${labelize(ap.status)}`,
        detail: ap.decisionReason ? `Decision note: ${ap.decisionReason}` : `${labelize(ap.requestType)} decision recorded`,
        actor: ap.decidedBy,
        status: ap.status,
      });
    }
  }

  events.sort((a, b) => (a.timestamp < b.timestamp ? 1 : a.timestamp > b.timestamp ? -1 : 0));
  return events;
}
