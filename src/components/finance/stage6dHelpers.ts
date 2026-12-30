import type { AuthenticatedUser } from '../../../shared/schemas/auth.ts';
import { ApiClientError } from '../../lib/api.ts';
import { parseMoneyToMinor } from './financeCalculations.ts';
import type {
  AccountTransferStatusDto,
  ApprovalRequestItem,
  ExpenseVoucherStatusDto,
  LedgerAccountItem,
} from './types.ts';

export const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024; // 8 MB — matches backend & migration 016

export const ALLOWED_ATTACHMENT_MIMES = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;

export type AllowedAttachmentMime = (typeof ALLOWED_ATTACHMENT_MIMES)[number];

const MIME_EXTENSIONS: Readonly<Record<AllowedAttachmentMime, ReadonlyArray<string>>> = {
  'application/pdf': ['.pdf'],
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/png': ['.png'],
  'image/webp': ['.webp'],
};

export type Stage6dUiPermission =
  | 'finance.transfers.read'
  | 'finance.transfers.create'
  | 'finance.transfers.approve'
  | 'finance.transfers.execute'
  | 'finance.transfers.reverse'
  | 'finance.expenses.categories.manage'
  | 'finance.expenses.read'
  | 'finance.expenses.create'
  | 'finance.expenses.approve'
  | 'finance.expenses.pay'
  | 'finance.expenses.reverse'
  | 'finance.expenses.attachments.read'
  | 'finance.expenses.attachments.manage'
  | 'finance.expenses.reports.read';

const UI_PERMISSION_FALLBACKS: Readonly<Record<Stage6dUiPermission, ReadonlyArray<string>>> = {
  'finance.transfers.read': ['finance.accounts.read', 'finance.reports.read'],
  'finance.transfers.create': ['finance.approvals.request'],
  'finance.transfers.approve': ['finance.approvals.decide'],
  'finance.transfers.execute': ['finance.accounts.manage'],
  'finance.transfers.reverse': ['finance.approvals.request', 'finance.approvals.decide'],
  'finance.expenses.categories.manage': ['finance.settings.manage'],
  'finance.expenses.read': ['finance.reports.read'],
  'finance.expenses.create': ['finance.approvals.request'],
  'finance.expenses.approve': ['finance.approvals.decide'],
  'finance.expenses.pay': ['finance.accounts.manage'],
  'finance.expenses.reverse': ['finance.approvals.request', 'finance.approvals.decide'],
  'finance.expenses.attachments.read': ['finance.reports.read'],
  'finance.expenses.attachments.manage': ['finance.approvals.request'],
  'finance.expenses.reports.read': ['finance.reports.read'],
};

/**
 * Mirrors backend hasStage6dPermission exactly for UI gating.
 * Backend authorization always remains authoritative.
 * Never bypasses maker/checker self-approval restrictions.
 */
export function hasStage6dPermissionUi(
  user: AuthenticatedUser,
  permission: Stage6dUiPermission,
): boolean {
  if (user.role === 'student' || user.role === 'parent') return false;
  if (user.role === 'admin') return true;
  if (user.permissions.includes(permission)) return true;
  return UI_PERMISSION_FALLBACKS[permission].some((p) => user.permissions.includes(p));
}

export const STAGE6D_STATUS_BADGE: Readonly<Record<string, string>> = {
  draft: 'bg-slate-100 text-slate-700 border-slate-300',
  pending: 'bg-amber-50 text-amber-800 border-amber-200',
  pending_approval: 'bg-amber-50 text-amber-800 border-amber-200',
  approved: 'bg-indigo-50 text-indigo-700 border-indigo-200',
  executed: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  paid: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  rejected: 'bg-rose-50 text-rose-800 border-rose-200',
  cancelled: 'bg-slate-100 text-slate-600 border-slate-300',
  reversed: 'bg-purple-50 text-purple-800 border-purple-200',
  active: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  inactive: 'bg-slate-100 text-slate-600 border-slate-300',
  in_review: 'bg-amber-50 text-amber-800 border-amber-200',
  completed: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  reopened: 'bg-purple-50 text-purple-800 border-purple-200',
  posted: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  matched: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  unmatched: 'bg-amber-50 text-amber-800 border-amber-200',
  adjusted: 'bg-indigo-50 text-indigo-700 border-indigo-200',
  timing_difference: 'bg-sky-50 text-sky-800 border-sky-200',
  exception_accepted: 'bg-slate-100 text-slate-700 border-slate-300',
};

export function getStatusBadgeClass(status: string): string {
  return STAGE6D_STATUS_BADGE[status] ?? 'bg-slate-100 text-slate-700 border-slate-200';
}

export interface TransferActionVisibility {
  canApprove: boolean;
  canReject: boolean;
  canCancel: boolean;
  canReverse: boolean;
  isSelfRequest: boolean;
}

export function getTransferAvailableActions(
  transfer: {
    status: AccountTransferStatusDto;
    requestedBy: string;
    reversalApprovalRequestId: string | null;
  },
  user: AuthenticatedUser,
): TransferActionVisibility {
  const isSelfRequest = transfer.requestedBy === user.id;
  // Mirrors backend evaluateApprovalDecision: exact granular permission required (no fallback).
  const canApprovePerm =
    user.role !== 'student' &&
    user.role !== 'parent' &&
    (user.role === 'admin' || user.permissions.includes('finance.transfers.approve'));
  const canCreatePerm = hasStage6dPermissionUi(user, 'finance.transfers.create');
  const canReversePerm = hasStage6dPermissionUi(user, 'finance.transfers.reverse');

  const isPending = transfer.status === 'pending_approval';
  return {
    isSelfRequest,
    canApprove: isPending && canApprovePerm && !isSelfRequest,
    canReject: isPending && canApprovePerm && !isSelfRequest,
    canCancel: isPending && canCreatePerm && (isSelfRequest || user.role === 'admin'),
    canReverse: transfer.status === 'executed' && canReversePerm,
  };
}

export interface VoucherActionVisibility {
  canEdit: boolean;
  canSubmit: boolean;
  canApprove: boolean;
  canReject: boolean;
  canPay: boolean;
  canCancel: boolean;
  canReverse: boolean;
  canUploadAttachment: boolean;
  canArchiveAttachment: boolean;
  canDownloadAttachment: boolean;
  isSelfRequest: boolean;
}

export function getVoucherAvailableActions(
  voucher: {
    status: ExpenseVoucherStatusDto;
    createdBy: string;
    requestedBy: string | null;
  },
  user: AuthenticatedUser,
): VoucherActionVisibility {
  const isSelfRequest = voucher.requestedBy === user.id;
  const isOwner = voucher.createdBy === user.id || isSelfRequest;

  const canCreate = hasStage6dPermissionUi(user, 'finance.expenses.create');
  // Mirrors backend evaluateApprovalDecision: exact granular permission required (no fallback).
  const canApprovePerm =
    user.role !== 'student' &&
    user.role !== 'parent' &&
    (user.role === 'admin' || user.permissions.includes('finance.expenses.approve'));
  const canPayPerm = hasStage6dPermissionUi(user, 'finance.expenses.pay');
  const canReversePerm = hasStage6dPermissionUi(user, 'finance.expenses.reverse');
  const canManageAtt = hasStage6dPermissionUi(user, 'finance.expenses.attachments.manage');
  const canReadAtt = hasStage6dPermissionUi(user, 'finance.expenses.attachments.read');

  const status = voucher.status;
  return {
    isSelfRequest,
    canEdit: status === 'draft' && canCreate,
    canSubmit: status === 'draft' && canCreate,
    canApprove: status === 'pending_approval' && canApprovePerm && !isSelfRequest,
    canReject: status === 'pending_approval' && canApprovePerm && !isSelfRequest,
    canPay: status === 'approved' && canPayPerm,
    canCancel:
      (status === 'draft' || status === 'pending_approval' || status === 'approved') &&
      canCreate &&
      (isOwner || user.role === 'admin'),
    canReverse: status === 'paid' && canReversePerm,
    canUploadAttachment:
      (status === 'draft' || status === 'pending_approval' || status === 'approved') &&
      canManageAtt,
    canArchiveAttachment:
      (status === 'draft' || status === 'rejected' || status === 'cancelled') &&
      canManageAtt,
    canDownloadAttachment: canReadAtt,
  };
}

/**
 * Enforces strict maker/checker visibility in the Approval Queue UI, mirroring backend
 * evaluateApprovalDecision exactly:
 * - Only pending requests can be decided.
 * - Requester can NEVER approve or reject their own request (even admin).
 * - Requires the exact requiredPermission (or distinct admin). No fallback permissions.
 */
export function canDecideApprovalUi(
  item: Pick<ApprovalRequestItem, 'status' | 'requestedBy' | 'requiredPermission' | 'requestType'>,
  user: AuthenticatedUser,
): boolean {
  if (user.role === 'student' || user.role === 'parent') return false;
  if (item.status !== 'pending') return false;
  if (item.requestedBy === user.id) return false;
  if (user.role === 'admin') return true;
  return user.permissions.includes(item.requiredPermission);
}

export function validateTransferFormInput(input: {
  sourceAccountId: string;
  destinationAccountId: string;
  amount: string;
  transferDate: string;
  reason: string;
}): string | null {
  if (!input.sourceAccountId) return 'Select a source financial account.';
  if (!input.destinationAccountId) return 'Select a destination financial account.';
  if (input.sourceAccountId === input.destinationAccountId) {
    return 'Source and destination financial accounts must be different.';
  }
  const minor = parseMoneyToMinor(input.amount);
  if (minor === null || minor <= 0n) {
    return 'Enter a valid transfer amount greater than zero (up to 2 decimal places).';
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.transferDate.trim())) {
    return 'Select a valid transfer date (YYYY-MM-DD).';
  }
  if (input.reason.trim().length < 3) {
    return 'Provide a clear transfer reason (minimum 3 characters).';
  }
  return null;
}

export function filterEligibleExpenseLedgerAccounts(
  accounts: ReadonlyArray<LedgerAccountItem>,
): LedgerAccountItem[] {
  return accounts.filter(
    (a) => a.accountType === 'expense' && !a.isControlAccount && a.isActive,
  );
}

export function validateExpenseCategoryFormInput(
  input: { code?: string; name: string; ledgerAccountId: string },
  options: { isEdit: boolean; eligibleLedgerIds?: ReadonlySet<string> },
): string | null {
  if (!options.isEdit) {
    const code = (input.code ?? '').trim();
    if (code.length < 2 || code.length > 30) {
      return 'Category code must be between 2 and 30 characters.';
    }
    if (!/^[A-Za-z0-9._-]+$/.test(code)) {
      return 'Category code may only contain letters, digits, dots, underscores, or hyphens.';
    }
  }
  if (input.name.trim().length < 2) {
    return 'Category name must be at least 2 characters.';
  }
  if (!input.ledgerAccountId) {
    return 'Select an active non-control expense ledger account.';
  }
  if (options.eligibleLedgerIds && !options.eligibleLedgerIds.has(input.ledgerAccountId)) {
    return 'Selected ledger account is not an active non-control expense account.';
  }
  return null;
}

export function validateExpenseVoucherDraftInput(input: {
  categoryId: string;
  expenseDate: string;
  description: string;
  amount: string;
  payeeName: string;
}): string | null {
  if (!input.categoryId) return 'Select an active expense category.';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.expenseDate.trim())) {
    return 'Select a valid expense date (YYYY-MM-DD).';
  }
  if (input.description.trim().length < 3) {
    return 'Provide a mandatory description (minimum 3 characters).';
  }
  if (input.payeeName.trim().length < 2) {
    return 'Provide a mandatory payee or vendor name (minimum 2 characters).';
  }
  const minor = parseMoneyToMinor(input.amount);
  if (minor === null || minor <= 0n) {
    return 'Enter a valid expense amount greater than zero (up to 2 decimal places).';
  }
  return null;
}

export function validateExpensePayInput(input: {
  financialAccountId: string;
  paymentMethod: string;
  paymentDate: string;
}): string | null {
  if (!input.financialAccountId) return 'Select an active financial account for payout.';
  if (!input.paymentMethod) return 'Select a payment method.';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.paymentDate.trim())) {
    return 'Select a valid payment date (YYYY-MM-DD).';
  }
  return null;
}

export function sanitizeDisplayFilename(raw: string): string {
  const base = raw.split(/[/\\]/).pop() ?? 'attachment';
  const cleaned = base.replace(/[^\w.\- ]+/g, '_').replace(/\.{2,}/g, '.').trim();
  return cleaned.length > 0 ? cleaned.slice(0, 160) : 'attachment';
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function validateAttachmentFileMeta(file: {
  name: string;
  type: string;
  size: number;
}): string | null {
  if (!file.name.trim()) return 'Selected file has an invalid filename.';
  if (file.size <= 0) return 'Selected file is empty.';
  if (file.size > MAX_ATTACHMENT_BYTES) {
    return `File exceeds the maximum allowed size of 8 MB (selected: ${formatFileSize(file.size)}).`;
  }
  const mime = file.type.toLowerCase();
  if (!(ALLOWED_ATTACHMENT_MIMES as ReadonlyArray<string>).includes(mime)) {
    return 'Only PDF, JPEG, PNG, and WebP files are permitted.';
  }
  const lowerName = file.name.toLowerCase();
  const allowedExts = MIME_EXTENSIONS[mime as AllowedAttachmentMime];
  if (!allowedExts.some((ext) => lowerName.endsWith(ext))) {
    return `File extension does not match file type (${mime}). Allowed: ${allowedExts.join(', ')}.`;
  }
  return null;
}

export function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== 'string') {
        reject(new Error('Unable to read selected file.'));
        return;
      }
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Unable to read selected file.'));
    reader.readAsDataURL(file);
  });
}

export async function downloadAttachmentBlob(url: string, fallbackFilename: string): Promise<void> {
  const response = await fetch(url, {
    credentials: 'include',
    headers: { 'X-Requested-With': 'XMLHttpRequest' },
  });
  if (!response.ok) {
    const contentType = response.headers.get('content-type') ?? '';
    if (contentType.includes('application/json')) {
      const payload = (await response.json()) as { error?: { code?: string; message?: string } };
      if (payload.error?.message) {
        throw new ApiClientError(
          response.status,
          payload.error.code ?? 'DOWNLOAD_FAILED',
          payload.error.message,
        );
      }
    }
    throw new ApiClientError(
      response.status,
      'DOWNLOAD_FAILED',
      response.status === 403
        ? 'You do not have permission to download this attachment.'
        : response.status === 404
          ? 'Attachment was not found.'
          : 'Unable to download attachment.',
    );
  }
  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement('a');
    anchor.href = objectUrl;
    anchor.download = sanitizeDisplayFilename(fallbackFilename);
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export interface ApprovalSummaryLine {
  reference: string | null;
  details: Array<{ label: string; value: string }>;
}

export function summarizeApprovalRequest(item: ApprovalRequestItem): ApprovalSummaryLine {
  const p = item.payload ?? {};
  const str = (key: string): string | null => {
    const v = p[key];
    return typeof v === 'string' && v.trim().length > 0 ? v.trim() : null;
  };

  switch (item.requestType) {
    case 'account_transfer':
      return {
        reference: str('transferNumber'),
        details: [
          { label: 'Source', value: str('sourceAccountCode') ?? str('sourceAccountId') ?? '—' },
          {
            label: 'Destination',
            value: str('destinationAccountCode') ?? str('destinationAccountId') ?? '—',
          },
          { label: 'Transfer date', value: str('transferDate') ?? '—' },
          ...(str('referenceNumber') ? [{ label: 'Reference', value: str('referenceNumber')! }] : []),
        ],
      };
    case 'transfer_reversal':
      return {
        reference: str('transferNumber'),
        details: [
          { label: 'Original transfer', value: str('transferNumber') ?? str('transferId') ?? '—' },
          { label: 'Reversal date', value: str('reversalDate') ?? '—' },
        ],
      };
    case 'expense_payment':
      return {
        reference: str('voucherNumber'),
        details: [
          { label: 'Category', value: str('categoryName') ?? str('categoryId') ?? '—' },
          { label: 'Payee / Vendor', value: str('payeeName') ?? '—' },
          { label: 'Expense date', value: str('expenseDate') ?? '—' },
        ],
      };
    case 'expense_reversal':
      return {
        reference: str('voucherNumber'),
        details: [
          { label: 'Original voucher', value: str('voucherNumber') ?? str('voucherId') ?? '—' },
          { label: 'Reversal date', value: str('reversalDate') ?? '—' },
        ],
      };
    case 'reconciliation_adjustment':
      return {
        reference: str('sessionNumber'),
        details: [
          { label: 'Adjustment type', value: str('adjustmentType') ? str('adjustmentType')!.replace(/_/g, ' ') : '—' },
          { label: 'Direction', value: str('direction') ?? '—' },
          { label: 'Counterpart', value: str('counterpartCode') ?? str('counterpartLedgerAccountId') ?? '—' },
          { label: 'Date', value: str('adjustmentDate') ?? '—' },
        ],
      };
    case 'reconciliation_completion':
      return {
        reference: str('sessionNumber'),
        details: [
          {
            label: 'Period',
            value:
              str('periodStartDate') && str('periodEndDate')
                ? `${str('periodStartDate')} to ${str('periodEndDate')}`
                : '—',
          },
          { label: 'Adjusted statement', value: str('adjustedStatementBalance') ?? '—' },
          { label: 'Adjusted book', value: str('adjustedBookBalance') ?? '—' },
          { label: 'Unexplained diff', value: str('unexplainedDifference') ?? '—' },
        ],
      };
    case 'reconciliation_reopen':
      return {
        reference: str('sessionNumber'),
        details: [
          {
            label: 'Previous version',
            value: typeof p.previousVersion === 'number' ? String(p.previousVersion) : '—',
          },
          { label: 'Previous statement', value: str('previousAdjustedStatementBalance') ?? str('previousStatementClosingBalance') ?? '—' },
          { label: 'Previous book', value: str('previousAdjustedBookBalance') ?? str('previousBookClosingBalance') ?? '—' },
          ...(str('reopenReason') ? [{ label: 'Reopen reason', value: str('reopenReason')! }] : []),
        ],
      };
    default:
      return {
        reference: str('receiptNumber') ?? str('invoiceNumber') ?? str('refundNumber') ?? str('sessionNumber') ?? null,
        details: [],
      };
  }
}

export function extractSafeErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiClientError) {
    if (err.details && err.details.length > 0) {
      const fieldMsg = err.details.map((d) => d.message).filter(Boolean).join(' ');
      if (fieldMsg) return `${err.message} ${fieldMsg}`;
    }
    return err.message;
  }
  return fallback;
}
