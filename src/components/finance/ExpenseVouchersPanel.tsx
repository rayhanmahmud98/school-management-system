import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Archive,
  Banknote,
  CheckCircle2,
  Download,
  Eye,
  Paperclip,
  Pencil,
  Plus,
  ReceiptText,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import type { AuthenticatedUser } from '../../../shared/schemas/auth.ts';
import {
  EXPENSE_VOUCHER_STATUSES,
  PAYMENT_METHODS,
  type ExpenseVoucherStatus,
  type PaymentMethod,
} from '../../../shared/schemas/finance.ts';
import { apiRequest } from '../../lib/api.ts';
import {
  downloadAttachmentBlob,
  extractSafeErrorMessage,
  formatFileSize,
  getStatusBadgeClass,
  getVoucherAvailableActions,
  hasStage6dPermissionUi,
  readFileAsBase64,
  sanitizeDisplayFilename,
  validateAttachmentFileMeta,
  validateExpensePayInput,
  validateExpenseVoucherDraftInput,
} from './stage6dHelpers.ts';
import {
  labelize,
  type ExpenseCategoryItemDto,
  type ExpenseVoucherDetailDto,
  type ExpenseVoucherListItemDto,
  type FinancialAccountItem,
} from './types.ts';

interface ExpenseVouchersPanelProps {
  currentUser: AuthenticatedUser;
  today: string;
  money: (val: number | string) => string;
}

interface VoucherCounts {
  draft: number;
  pending_approval: number;
  approved: number;
  rejected: number;
  paid: number;
  cancelled: number;
  reversed: number;
}

const PAGE_SIZE = 25;

export function ExpenseVouchersPanel({
  currentUser,
  today,
  money,
}: ExpenseVouchersPanelProps) {
  const canCreate = hasStage6dPermissionUi(currentUser, 'finance.expenses.create');
  const canReadAccounts =
    currentUser.role === 'admin' ||
    currentUser.permissions.includes('finance.accounts.read') ||
    hasStage6dPermissionUi(currentUser, 'finance.expenses.pay');

  const [items, setItems] = useState<ExpenseVoucherListItemDto[]>([]);
  const [total, setTotal] = useState(0);
  const [counts, setCounts] = useState<VoucherCounts | null>(null);
  const [page, setPage] = useState(1);

  const [categories, setCategories] = useState<ExpenseCategoryItemDto[]>([]);
  const [accounts, setAccounts] = useState<FinancialAccountItem[]>([]);

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<ExpenseVoucherStatus | ''>('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Create / edit draft form
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formCategoryId, setFormCategoryId] = useState('');
  const [formDate, setFormDate] = useState(today);
  const [formDescription, setFormDescription] = useState('');
  const [formPayeeName, setFormPayeeName] = useState('');
  const [formPayeeContact, setFormPayeeContact] = useState('');
  const [formAmount, setFormAmount] = useState('');
  const [formAccountId, setFormAccountId] = useState('');
  const [formPaymentMethod, setFormPaymentMethod] = useState<PaymentMethod | ''>('');
  const [formPaymentRef, setFormPaymentRef] = useState('');
  const [formNotes, setFormNotes] = useState('');
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  // Detail modal
  const [selected, setSelected] = useState<ExpenseVoucherDetailDto | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [uploadingAtt, setUploadingAtt] = useState(false);
  const [attFile, setAttFile] = useState<File | null>(null);
  const [attDescription, setAttDescription] = useState('');
  const [attError, setAttError] = useState<string | null>(null);

  // Action modal
  const [actionDialog, setActionDialog] = useState<{
    mode: 'submit' | 'approve' | 'reject' | 'cancel' | 'pay' | 'reverse';
    voucher: ExpenseVoucherDetailDto;
  } | null>(null);
  const [actionReason, setActionReason] = useState('');
  const [actionDate, setActionDate] = useState(today);
  const [payAccountId, setPayAccountId] = useState('');
  const [payMethod, setPayMethod] = useState<PaymentMethod>('bank_transfer');
  const [payRef, setPayRef] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);

  const activeCategories = useMemo(
    () => categories.filter((c) => c.status === 'active'),
    [categories],
  );
  const activeAccounts = useMemo(
    () => accounts.filter((a) => a.status === 'active'),
    [accounts],
  );

  const loadRefs = useCallback(async () => {
    try {
      const catRes = await apiRequest<{ items: ExpenseCategoryItemDto[] }>(
        '/api/finance/expenses/categories',
      );
      setCategories(catRes.items);
    } catch {
      // Categories error surfaced if form opened empty.
    }
    if (canReadAccounts) {
      try {
        const accRes = await apiRequest<{ items: FinancialAccountItem[] }>('/api/finance/accounts');
        setAccounts(accRes.items);
      } catch {
        // Optional for draft creation; authoritative on payout.
      }
    }
  }, [canReadAccounts]);

  const loadCounts = useCallback(async () => {
    try {
      const fetchTotal = (status: ExpenseVoucherStatus) => {
        const qs = new URLSearchParams({ page: '1', pageSize: '1', status });
        return apiRequest<{ total: number }>(`/api/finance/expenses?${qs.toString()}`).then(
          (r) => r.total,
        );
      };
      const [draft, pending, approved, rejected, paid, cancelled, reversed] = await Promise.all([
        fetchTotal('draft'),
        fetchTotal('pending_approval'),
        fetchTotal('approved'),
        fetchTotal('rejected'),
        fetchTotal('paid'),
        fetchTotal('cancelled'),
        fetchTotal('reversed'),
      ]);
      setCounts({
        draft,
        pending_approval: pending,
        approved,
        rejected,
        paid,
        cancelled,
        reversed,
      });
    } catch {
      setCounts(null);
    }
  }, []);

  const loadVouchers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        page: String(page),
        pageSize: String(PAGE_SIZE),
      });
      if (search.trim()) qs.set('search', search.trim());
      if (statusFilter) qs.set('status', statusFilter);
      if (categoryFilter) qs.set('categoryId', categoryFilter);
      if (dateFrom) qs.set('from', dateFrom);
      if (dateTo) qs.set('to', dateTo);
      const res = await apiRequest<{
        total: number;
        page: number;
        pageSize: number;
        items: ExpenseVoucherListItemDto[];
      }>(`/api/finance/expenses?${qs.toString()}`);
      setItems(res.items);
      setTotal(res.total);
    } catch (err) {
      setError(extractSafeErrorMessage(err, 'Unable to load expense vouchers.'));
    } finally {
      setLoading(false);
    }
  }, [page, search, statusFilter, categoryFilter, dateFrom, dateTo]);

  useEffect(() => {
    void loadVouchers();
  }, [loadVouchers]);

  useEffect(() => {
    void loadRefs();
    void loadCounts();
  }, [loadRefs, loadCounts]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || submitting || uploadingAtt) return;
      if (actionDialog) {
        setActionDialog(null);
        setActionReason('');
        setActionError(null);
      } else if (selected) {
        setSelected(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [actionDialog, selected, submitting, uploadingAtt]);

  function resetDraftForm() {
    setEditingId(null);
    setFormCategoryId('');
    setFormDate(today);
    setFormDescription('');
    setFormPayeeName('');
    setFormPayeeContact('');
    setFormAmount('');
    setFormAccountId('');
    setFormPaymentMethod('');
    setFormPaymentRef('');
    setFormNotes('');
    setPendingFile(null);
    setFormError(null);
  }

  function startEditDraft(v: ExpenseVoucherDetailDto) {
    setEditingId(v.id);
    setFormCategoryId(v.categoryId);
    setFormDate(v.expenseDate);
    setFormDescription(v.description);
    setFormPayeeName(v.payeeName);
    setFormPayeeContact(v.payeeContact ?? '');
    setFormAmount(v.amount);
    setFormAccountId(v.financialAccountId ?? '');
    setFormPaymentMethod((v.paymentMethod as PaymentMethod | null) ?? '');
    setFormPaymentRef(v.paymentReference ?? '');
    setFormNotes(v.notes ?? '');
    setPendingFile(null);
    setFormError(null);
    setSelected(null);
    setShowForm(true);
  }

  async function openDetail(id: string) {
    setDetailLoading(true);
    setError(null);
    setAttError(null);
    setAttFile(null);
    setAttDescription('');
    try {
      const res = await apiRequest<{ voucher: ExpenseVoucherDetailDto }>(
        `/api/finance/expenses/${id}`,
      );
      setSelected(res.voucher);
    } catch (err) {
      setError(extractSafeErrorMessage(err, 'Unable to load expense voucher details.'));
    } finally {
      setDetailLoading(false);
    }
  }

  async function uploadFileToVoucher(voucherId: string, file: File, desc: string | null) {
    const fileErr = validateAttachmentFileMeta(file);
    if (fileErr) {
      throw new Error(fileErr);
    }
    const contentBase64 = await readFileAsBase64(file);
    await apiRequest(`/api/finance/expenses/${voucherId}/attachments`, {
      method: 'POST',
      body: JSON.stringify({
        originalFilename: file.name,
        mimeType: file.type,
        contentBase64,
        description: desc,
      }),
    });
  }

  async function handleSaveDraft(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    setFormError(null);
    setError(null);
    setNotice(null);

    const validationErr = validateExpenseVoucherDraftInput({
      categoryId: formCategoryId,
      expenseDate: formDate,
      description: formDescription,
      amount: formAmount,
      payeeName: formPayeeName,
    });
    if (validationErr) {
      setFormError(validationErr);
      return;
    }

    if (pendingFile) {
      const fileErr = validateAttachmentFileMeta(pendingFile);
      if (fileErr) {
        setFormError(fileErr);
        return;
      }
    }

    setSubmitting(true);
    try {
      const body = {
        categoryId: formCategoryId,
        expenseDate: formDate,
        description: formDescription.trim(),
        amount: formAmount.trim(),
        payeeName: formPayeeName.trim(),
        payeeContact: formPayeeContact.trim() || null,
        paymentMethod: formPaymentMethod || null,
        financialAccountId: formAccountId || null,
        paymentReference: formPaymentRef.trim() || null,
        notes: formNotes.trim() || null,
      };

      let targetId = editingId;
      let label = '';
      if (editingId) {
        await apiRequest(`/api/finance/expenses/${editingId}`, {
          method: 'PATCH',
          body: JSON.stringify(body),
        });
        label = 'Draft voucher updated.';
      } else {
        const res = await apiRequest<{ id: string; voucherNumber: string }>('/api/finance/expenses', {
          method: 'POST',
          body: JSON.stringify(body),
        });
        targetId = res.id;
        label = `Draft voucher ${res.voucherNumber} created.`;
      }

      if (pendingFile && targetId) {
        try {
          await uploadFileToVoucher(targetId, pendingFile, null);
          label += ` Attachment "${sanitizeDisplayFilename(pendingFile.name)}" uploaded.`;
        } catch (attErr) {
          setNotice(label);
          setError(
            `Voucher saved, but attachment upload failed: ${extractSafeErrorMessage(
              attErr,
              attErr instanceof Error ? attErr.message : 'Unable to upload attachment.',
            )}`,
          );
          resetDraftForm();
          setShowForm(false);
          await Promise.all([loadVouchers(), loadCounts()]);
          return;
        }
      }

      setNotice(label);
      resetDraftForm();
      setShowForm(false);
      setPage(1);
      await Promise.all([loadVouchers(), loadCounts()]);
    } catch (err) {
      setFormError(extractSafeErrorMessage(err, 'Unable to save expense voucher.'));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleUploadDetailAttachment(e: React.FormEvent) {
    e.preventDefault();
    if (!selected || !attFile || uploadingAtt) return;
    setAttError(null);
    const fileErr = validateAttachmentFileMeta(attFile);
    if (fileErr) {
      setAttError(fileErr);
      return;
    }
    setUploadingAtt(true);
    try {
      await uploadFileToVoucher(selected.id, attFile, attDescription.trim() || null);
      setNotice(`Attachment "${sanitizeDisplayFilename(attFile.name)}" uploaded.`);
      setAttFile(null);
      setAttDescription('');
      await Promise.all([openDetail(selected.id), loadVouchers()]);
    } catch (err) {
      setAttError(
        extractSafeErrorMessage(
          err,
          err instanceof Error ? err.message : 'Unable to upload attachment.',
        ),
      );
    } finally {
      setUploadingAtt(false);
    }
  }

  async function handleDownload(voucherId: string, attachmentId: string, filename: string) {
    setAttError(null);
    try {
      await downloadAttachmentBlob(
        `/api/finance/expenses/${voucherId}/attachments/${attachmentId}`,
        filename,
      );
    } catch (err) {
      setAttError(extractSafeErrorMessage(err, 'Unable to download attachment.'));
    }
  }

  async function handleArchiveAttachment(voucherId: string, attachmentId: string, filename: string) {
    if (uploadingAtt) return;
    setAttError(null);
    setUploadingAtt(true);
    try {
      await apiRequest(`/api/finance/expenses/${voucherId}/attachments/${attachmentId}`, {
        method: 'DELETE',
      });
      setNotice(`Attachment "${sanitizeDisplayFilename(filename)}" archived.`);
      await Promise.all([openDetail(voucherId), loadVouchers()]);
    } catch (err) {
      setAttError(extractSafeErrorMessage(err, 'Unable to archive attachment.'));
    } finally {
      setUploadingAtt(false);
    }
  }

  async function handleConfirmAction(e: React.FormEvent) {
    e.preventDefault();
    if (!actionDialog || submitting) return;
    setActionError(null);
    setError(null);
    setNotice(null);

    const { mode, voucher } = actionDialog;
    const trimmedReason = actionReason.trim();

    if ((mode === 'reject' || mode === 'reverse') && trimmedReason.length < 3) {
      setActionError('Provide a clear reason (minimum 3 characters).');
      return;
    }

    if (mode === 'pay') {
      const payErr = validateExpensePayInput({
        financialAccountId: payAccountId,
        paymentMethod: payMethod,
        paymentDate: actionDate,
      });
      if (payErr) {
        setActionError(payErr);
        return;
      }
    }

    setSubmitting(true);
    try {
      if (mode === 'submit') {
        const res = await apiRequest<{ approvalRequestNumber?: string }>(
          `/api/finance/expenses/${voucher.id}/submit`,
          {
            method: 'POST',
            body: JSON.stringify({ reason: trimmedReason || null }),
          },
        );
        setNotice(
          `Voucher ${voucher.voucherNumber} submitted for approval${
            res.approvalRequestNumber ? ` (${res.approvalRequestNumber})` : ''
          }.`,
        );
      } else if (mode === 'approve') {
        await apiRequest(`/api/finance/expenses/${voucher.id}/approve`, {
          method: 'POST',
          body: JSON.stringify({ reason: trimmedReason || null }),
        });
        setNotice(
          `Voucher ${voucher.voucherNumber} approved. Proceed to Pay approved voucher when ready to disburse.`,
        );
      } else if (mode === 'reject') {
        await apiRequest(`/api/finance/expenses/${voucher.id}/reject`, {
          method: 'POST',
          body: JSON.stringify({ reason: trimmedReason }),
        });
        setNotice(`Voucher ${voucher.voucherNumber} rejected.`);
      } else if (mode === 'cancel') {
        await apiRequest(`/api/finance/expenses/${voucher.id}/cancel`, {
          method: 'POST',
          body: JSON.stringify({ reason: trimmedReason || null }),
        });
        setNotice(`Voucher ${voucher.voucherNumber} cancelled.`);
      } else if (mode === 'pay') {
        const res = await apiRequest<{ journalEntryNumber?: string }>(
          `/api/finance/expenses/${voucher.id}/pay`,
          {
            method: 'POST',
            body: JSON.stringify({
              financialAccountId: payAccountId,
              paymentMethod: payMethod,
              paymentDate: actionDate,
              paymentReference: payRef.trim() || null,
            }),
          },
        );
        setNotice(
          `Voucher ${voucher.voucherNumber} paid${
            res.journalEntryNumber ? ` · Journal ${res.journalEntryNumber}` : ''
          }.`,
        );
      } else {
        const res = await apiRequest<{ approvalRequestNumber?: string }>(
          `/api/finance/expenses/${voucher.id}/reverse`,
          {
            method: 'POST',
            body: JSON.stringify({ reason: trimmedReason, reversalDate: actionDate }),
          },
        );
        setNotice(
          `Reversal request submitted for ${voucher.voucherNumber}${
            res.approvalRequestNumber ? ` (${res.approvalRequestNumber})` : ''
          }.`,
        );
      }
      setActionDialog(null);
      setActionReason('');
      await Promise.all([loadVouchers(), loadCounts(), loadRefs(), openDetail(voucher.id)]);
    } catch (err) {
      setActionError(extractSafeErrorMessage(err, 'Unable to complete voucher action.'));
    } finally {
      setSubmitting(false);
    }
  }

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-900 flex items-center gap-2">
            <ReceiptText className="w-5 h-5 text-indigo-600" aria-hidden="true" />
            Expense vouchers
          </h2>
          <p className="text-xs text-slate-600 mt-0.5">
            Draft, submit, approve, pay, attach supporting bills (up to 8 MB), and reverse expenses with full double-entry audit trail.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              void loadVouchers();
              void loadCounts();
              void loadRefs();
            }}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            Refresh
          </button>
          {canCreate && (
            <button
              type="button"
              onClick={() => {
                if (showForm) {
                  resetDraftForm();
                  setShowForm(false);
                } else {
                  resetDraftForm();
                  setShowForm(true);
                }
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-indigo-600 hover:bg-indigo-700 rounded-md"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              {showForm ? 'Close form' : 'New draft voucher'}
            </button>
          )}
        </div>
      </div>

      {/* Authoritative backend counts per status */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5">
        {[
          { label: 'Draft', value: counts?.draft },
          { label: 'Pending', value: counts?.pending_approval },
          { label: 'Approved', value: counts?.approved },
          { label: 'Rejected', value: counts?.rejected },
          { label: 'Paid', value: counts?.paid },
          { label: 'Cancelled', value: counts?.cancelled },
          { label: 'Reversed', value: counts?.reversed },
        ].map((m) => (
          <div
            key={m.label}
            className="bg-white border border-slate-200 rounded-lg px-3 py-2"
          >
            <p className="text-[11px] text-slate-500">{m.label}</p>
            <p className="text-base font-mono font-semibold tabular-nums text-slate-900 mt-0.5">
              {m.value ?? '—'}
            </p>
          </div>
        ))}
      </div>

      {error && (
        <div role="alert" className="p-3 text-sm text-rose-800 bg-rose-50 border border-rose-200 rounded-md">
          {error}
        </div>
      )}
      {notice && (
        <div role="status" className="p-3 text-sm text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-md">
          {notice}
        </div>
      )}

      {showForm && canCreate && (
        <form
          onSubmit={(e) => void handleSaveDraft(e)}
          className="bg-white border border-indigo-200 rounded-lg p-5 space-y-4"
        >
          <div className="flex items-center justify-between border-b border-slate-200 pb-2">
            <h3 className="text-sm font-semibold text-slate-900">
              {editingId ? 'Edit draft expense voucher' : 'Create draft expense voucher'}
            </h3>
            <span className="text-[11px] text-slate-500">
              Saves as draft — submit for maker/checker approval before payout
            </span>
          </div>
          {formError && (
            <div role="alert" className="p-2.5 text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-md">
              {formError}
            </div>
          )}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            <div>
              <label htmlFor="exp-v-cat" className="block text-xs font-medium text-slate-700 mb-1">
                Expense category *
              </label>
              <select
                id="exp-v-cat"
                required
                value={formCategoryId}
                onChange={(e) => setFormCategoryId(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
              >
                <option value="">Select active category</option>
                {activeCategories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.code} → {c.ledgerAccountCode})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="exp-v-date" className="block text-xs font-medium text-slate-700 mb-1">
                Expense date *
              </label>
              <input
                id="exp-v-date"
                type="date"
                required
                value={formDate}
                onChange={(e) => setFormDate(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label htmlFor="exp-v-amount" className="block text-xs font-medium text-slate-700 mb-1">
                Amount (BDT) *
              </label>
              <input
                id="exp-v-amount"
                type="text"
                inputMode="decimal"
                required
                value={formAmount}
                onChange={(e) => setFormAmount(e.target.value)}
                placeholder="0.00"
                className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label htmlFor="exp-v-payee" className="block text-xs font-medium text-slate-700 mb-1">
                Payee / Vendor name *
              </label>
              <input
                id="exp-v-payee"
                required
                minLength={2}
                maxLength={160}
                value={formPayeeName}
                onChange={(e) => setFormPayeeName(e.target.value)}
                placeholder="e.g. DESCO / ABC Stationers"
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label htmlFor="exp-v-contact" className="block text-xs font-medium text-slate-700 mb-1">
                Payee contact (optional)
              </label>
              <input
                id="exp-v-contact"
                maxLength={120}
                value={formPayeeContact}
                onChange={(e) => setFormPayeeContact(e.target.value)}
                placeholder="Phone or email"
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label htmlFor="exp-v-account" className="block text-xs font-medium text-slate-700 mb-1">
                Planned financial account (optional)
              </label>
              <select
                id="exp-v-account"
                value={formAccountId}
                onChange={(e) => setFormAccountId(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
              >
                <option value="">Decide at payout</option>
                {activeAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} ({a.code})
                    {a.accountNumberMasked ? ` · ${a.accountNumberMasked}` : ''}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="exp-v-method" className="block text-xs font-medium text-slate-700 mb-1">
                Payment method (optional)
              </label>
              <select
                id="exp-v-method"
                value={formPaymentMethod}
                onChange={(e) => setFormPaymentMethod(e.target.value as PaymentMethod | '')}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
              >
                <option value="">Select method</option>
                {PAYMENT_METHODS.map((m) => (
                  <option key={m} value={m}>
                    {labelize(m)}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="exp-v-ref" className="block text-xs font-medium text-slate-700 mb-1">
                Payment reference (optional)
              </label>
              <input
                id="exp-v-ref"
                maxLength={100}
                value={formPaymentRef}
                onChange={(e) => setFormPaymentRef(e.target.value)}
                placeholder="Bill / invoice / cheque ref"
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label htmlFor="exp-v-file" className="block text-xs font-medium text-slate-700 mb-1">
                Attachment (PDF/JPG/PNG/WebP, max 8 MB)
              </label>
              <input
                id="exp-v-file"
                type="file"
                accept=".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp"
                onChange={(e) => {
                  const f = e.target.files?.[0] ?? null;
                  setPendingFile(f);
                  if (f) {
                    const msg = validateAttachmentFileMeta(f);
                    setFormError(msg);
                  }
                }}
                className="w-full text-xs text-slate-600 file:mr-2 file:py-1.5 file:px-2.5 file:rounded file:border file:border-slate-300 file:text-xs file:bg-slate-50"
              />
              {pendingFile && (
                <p className="text-[11px] text-slate-500 mt-1">
                  {sanitizeDisplayFilename(pendingFile.name)} ({formatFileSize(pendingFile.size)})
                </p>
              )}
            </div>
            <div className="md:col-span-2 lg:col-span-3">
              <label htmlFor="exp-v-desc" className="block text-xs font-medium text-slate-700 mb-1">
                Description *
              </label>
              <input
                id="exp-v-desc"
                required
                minLength={3}
                maxLength={500}
                value={formDescription}
                onChange={(e) => setFormDescription(e.target.value)}
                placeholder="Describe the expense clearly for approver & audit review"
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
              />
            </div>
            <div className="md:col-span-2 lg:col-span-3">
              <label htmlFor="exp-v-notes" className="block text-xs font-medium text-slate-700 mb-1">
                Internal notes (optional)
              </label>
              <input
                id="exp-v-notes"
                maxLength={500}
                value={formNotes}
                onChange={(e) => setFormNotes(e.target.value)}
                placeholder="Optional internal notes"
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
              />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={() => {
                resetDraftForm();
                setShowForm(false);
              }}
              className="px-3 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-xs font-medium text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 rounded-md"
            >
              {submitting ? 'Saving...' : editingId ? 'Update draft' : 'Save draft'}
            </button>
          </div>
        </form>
      )}

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[200px] max-w-xs">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" aria-hidden="true" />
          <input
            type="search"
            aria-label="Search expense vouchers"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Search voucher, payee, description..."
            className="w-full pl-8 pr-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
          />
        </div>
        <select
          aria-label="Filter voucher status"
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value as ExpenseVoucherStatus | '');
            setPage(1);
          }}
          className="px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
        >
          <option value="">All statuses</option>
          {EXPENSE_VOUCHER_STATUSES.map((s) => (
            <option key={s} value={s}>
              {labelize(s)}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter voucher category"
          value={categoryFilter}
          onChange={(e) => {
            setCategoryFilter(e.target.value);
            setPage(1);
          }}
          className="px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
        >
          <option value="">All categories</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name} ({c.code})
            </option>
          ))}
        </select>
        <input
          type="date"
          aria-label="Filter vouchers from date"
          value={dateFrom}
          onChange={(e) => {
            setDateFrom(e.target.value);
            setPage(1);
          }}
          className="px-2.5 py-2 text-xs border border-slate-300 rounded-md bg-white"
        />
        <input
          type="date"
          aria-label="Filter vouchers to date"
          value={dateTo}
          onChange={(e) => {
            setDateTo(e.target.value);
            setPage(1);
          }}
          className="px-2.5 py-2 text-xs border border-slate-300 rounded-md bg-white"
        />
      </div>

      {/* Table */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        {loading ? (
          <p className="p-6 text-sm text-slate-500">Loading expense vouchers...</p>
        ) : items.length === 0 ? (
          <p className="p-6 text-sm text-slate-500">
            No expense vouchers match the selected filters.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="px-4 py-2.5">Voucher # / Date</th>
                  <th className="px-4 py-2.5">Category & Description</th>
                  <th className="px-4 py-2.5">Payee</th>
                  <th className="px-4 py-2.5 text-right">Amount</th>
                  <th className="px-4 py-2.5">Account</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5">Requester / Paid</th>
                  <th className="px-4 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {items.map((v) => (
                  <tr key={v.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 font-mono whitespace-nowrap">
                      <span className="font-medium text-slate-900">{v.voucherNumber}</span>
                      <span className="block text-[11px] text-slate-500">{v.expenseDate}</span>
                    </td>
                    <td className="px-4 py-3 max-w-xs">
                      <span className="font-medium text-slate-900">{v.categoryName}</span>
                      <span className="block text-[11px] text-slate-600 truncate">
                        {v.description}
                      </span>
                      {v.attachmentCount > 0 && (
                        <span className="inline-flex items-center gap-1 text-[10px] text-slate-500 mt-0.5">
                          <Paperclip className="w-3 h-3" aria-hidden="true" />
                          {v.attachmentCount} file(s)
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-slate-800">{v.payeeName}</td>
                    <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums text-slate-900 whitespace-nowrap">
                      {money(v.amount)}
                    </td>
                    <td className="px-4 py-3 text-slate-600 whitespace-nowrap">
                      {v.financialAccountCode ?? '—'}
                      {v.paymentMethod && (
                        <span className="block text-[11px] text-slate-500">
                          {labelize(v.paymentMethod)}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <span
                        className={`inline-flex px-2 py-0.5 text-[10px] font-medium uppercase rounded border ${getStatusBadgeClass(
                          v.status,
                        )}`}
                      >
                        {labelize(v.status)}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-[11px] text-slate-600">
                      <div>{v.createdByName ?? 'Unknown'}</div>
                      {v.paidByName && (
                        <div className="text-emerald-700">Paid: {v.paidByName}</div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => void openDetail(v.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-indigo-700 bg-indigo-50 border border-indigo-200 rounded hover:bg-indigo-100"
                      >
                        <Eye className="w-3 h-3" aria-hidden="true" />
                        Details
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="px-4 py-2.5 border-t border-slate-200 bg-slate-50 flex items-center justify-between text-xs text-slate-600">
          <span>
            Showing {items.length} of {total} voucher(s)
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="px-2.5 py-1 bg-white border border-slate-300 rounded disabled:opacity-50"
            >
              Previous
            </button>
            <span className="font-mono">
              Page {page} / {totalPages}
            </span>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="px-2.5 py-1 bg-white border border-slate-300 rounded disabled:opacity-50"
            >
              Next
            </button>
          </div>
        </div>
      </section>

      {detailLoading && (
        <div className="fixed inset-0 z-50 bg-slate-900/30 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-lg px-6 py-4 text-sm text-slate-600">
            Loading voucher details...
          </div>
        </div>
      )}

      {selected && (() => {
        const actions = getVoucherAvailableActions(selected, currentUser);
        return (
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Expense voucher ${selected.voucherNumber} details`}
            className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4"
          >
            <div className="bg-white border border-slate-200 rounded-lg p-6 w-full max-w-2xl max-h-[88vh] overflow-y-auto space-y-4">
              <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-3">
                <div>
                  <h3 className="text-base font-semibold text-slate-900 font-mono">
                    {selected.voucherNumber}
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {selected.expenseDate} ·{' '}
                    <span
                      className={`inline-flex px-1.5 py-0.5 text-[10px] font-medium uppercase rounded border ${getStatusBadgeClass(
                        selected.status,
                      )}`}
                    >
                      {labelize(selected.status)}
                    </span>
                  </p>
                </div>
                <button
                  type="button"
                  aria-label="Close voucher details"
                  onClick={() => setSelected(null)}
                  className="p-1 text-slate-500 hover:text-slate-900"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs bg-slate-50 border border-slate-200 rounded-md p-3.5">
                <div>
                  <span className="text-slate-500 block">Category / GL account</span>
                  <span className="font-medium text-slate-900">
                    {selected.categoryName} ({selected.categoryCode})
                  </span>
                  <span className="block font-mono text-slate-500">
                    {selected.ledgerAccountCode} · {selected.ledgerAccountName}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">Amount</span>
                  <span className="font-mono text-sm font-semibold text-slate-900">
                    {money(selected.amount)}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">Payee / Vendor</span>
                  <span className="font-medium text-slate-900">{selected.payeeName}</span>
                  {selected.payeeContact && (
                    <span className="block text-slate-500">{selected.payeeContact}</span>
                  )}
                </div>
                <div>
                  <span className="text-slate-500 block">Payment account & method</span>
                  <span className="text-slate-800">
                    {selected.financialAccountName
                      ? `${selected.financialAccountName} (${selected.financialAccountCode})`
                      : 'Not yet assigned'}
                    {selected.paymentMethod ? ` · ${labelize(selected.paymentMethod)}` : ''}
                  </span>
                  {selected.financialAccountMasked && (
                    <span className="block font-mono text-slate-500">
                      {selected.financialAccountMasked}
                    </span>
                  )}
                </div>
                <div>
                  <span className="text-slate-500 block">Approval request</span>
                  <span className="font-mono text-slate-800">
                    {selected.approvalRequestNumber ?? '—'}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">Journal entry</span>
                  <span className="font-mono text-slate-800">
                    {selected.journalEntryNumber ?? 'Not yet posted'}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">Created / Requested by</span>
                  <span className="text-slate-800">
                    {selected.createdByName ?? '—'}
                    {selected.requestedByName ? ` / ${selected.requestedByName}` : ''}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">Approved / Paid by</span>
                  <span className="text-slate-800">
                    {selected.approvedByName ?? '—'} / {selected.paidByName ?? '—'}
                  </span>
                </div>
              </div>

              <div className="text-xs space-y-1">
                <span className="text-slate-500 font-medium block">Description</span>
                <p className="p-2.5 bg-slate-50 border border-slate-200 rounded text-slate-800">
                  {selected.description}
                </p>
                {selected.notes && (
                  <p className="text-slate-600 pt-1">Notes: {selected.notes}</p>
                )}
              </div>

              {(selected.reversalJournalEntryNumber || selected.reversalReason) && (
                <div className="text-xs bg-purple-50 border border-purple-200 rounded-md p-3 space-y-1">
                  <p className="font-semibold text-purple-900">Reversal history</p>
                  <p className="text-purple-800">
                    Reversed by: {selected.reversedByName ?? '—'}
                    {selected.reversedAt ? ` on ${selected.reversedAt.slice(0, 10)}` : ''}
                  </p>
                  {selected.reversalJournalEntryNumber && (
                    <p className="font-mono text-purple-800">
                      Reversal journal: {selected.reversalJournalEntryNumber}
                    </p>
                  )}
                  {selected.reversalReason && (
                    <p className="text-purple-800">Reason: {selected.reversalReason}</p>
                  )}
                </div>
              )}

              {/* Attachments */}
              <div className="text-xs space-y-2 border-t border-slate-200 pt-3">
                <p className="font-medium text-slate-800 flex items-center gap-1.5">
                  <Paperclip className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
                  Supporting attachments ({selected.attachments.length})
                </p>
                {attError && (
                  <div role="alert" className="p-2 text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded">
                    {attError}
                  </div>
                )}
                {selected.attachments.length === 0 ? (
                  <p className="text-slate-500">No supporting documents attached.</p>
                ) : (
                  <ul className="divide-y divide-slate-200 border border-slate-200 rounded-md">
                    {selected.attachments.map((att) => (
                      <li
                        key={att.id}
                        className="px-3 py-2 flex flex-wrap items-center justify-between gap-2"
                      >
                        <div>
                          <span className="font-medium text-slate-900">
                            {sanitizeDisplayFilename(att.originalFilename)}
                          </span>
                          <span className="block text-[11px] text-slate-500">
                            {att.mimeType} · {formatFileSize(att.fileSizeBytes)} ·{' '}
                            {att.uploadedByName ?? 'Unknown'}
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          {actions.canDownloadAttachment && (
                            <button
                              type="button"
                              onClick={() =>
                                void handleDownload(selected.id, att.id, att.originalFilename)
                              }
                              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-indigo-700 bg-indigo-50 border border-indigo-200 rounded hover:bg-indigo-100"
                            >
                              <Download className="w-3 h-3" aria-hidden="true" />
                              Download
                            </button>
                          )}
                          {actions.canArchiveAttachment && (
                            <button
                              type="button"
                              disabled={uploadingAtt}
                              onClick={() =>
                                void handleArchiveAttachment(
                                  selected.id,
                                  att.id,
                                  att.originalFilename,
                                )
                              }
                              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-700 bg-white border border-slate-300 rounded hover:bg-slate-50"
                            >
                              <Archive className="w-3 h-3" aria-hidden="true" />
                              Archive
                            </button>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}

                {actions.canUploadAttachment && (
                  <form
                    onSubmit={(e) => void handleUploadDetailAttachment(e)}
                    className="flex flex-wrap items-center gap-2 pt-1"
                  >
                    <input
                      type="file"
                      aria-label="Upload supporting attachment"
                      accept=".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp"
                      onChange={(e) => {
                        const f = e.target.files?.[0] ?? null;
                        setAttFile(f);
                        setAttError(f ? validateAttachmentFileMeta(f) : null);
                      }}
                      className="text-[11px] text-slate-600 file:mr-2 file:py-1 file:px-2 file:rounded file:border file:border-slate-300 file:bg-slate-50"
                    />
                    <input
                      type="text"
                      maxLength={300}
                      value={attDescription}
                      onChange={(e) => setAttDescription(e.target.value)}
                      placeholder="Label (optional)"
                      className="px-2 py-1 text-xs border border-slate-300 rounded flex-1 min-w-[140px]"
                    />
                    <button
                      type="submit"
                      disabled={!attFile || uploadingAtt}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-[11px] font-medium text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 rounded"
                    >
                      <Upload className="w-3 h-3" aria-hidden="true" />
                      {uploadingAtt ? 'Uploading...' : 'Upload'}
                    </button>
                  </form>
                )}
              </div>

              {actions.isSelfRequest && selected.status === 'pending_approval' && (
                <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded p-2.5">
                  You submitted this voucher for approval. A second distinct authorized user must approve or reject it.
                </p>
              )}

              <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-slate-200">
                {actions.canEdit && (
                  <button
                    type="button"
                    onClick={() => startEditDraft(selected)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
                  >
                    <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                    Edit draft
                  </button>
                )}
                {actions.canCancel && (
                  <button
                    type="button"
                    onClick={() => {
                      setActionDialog({ mode: 'cancel', voucher: selected });
                      setActionReason('');
                      setActionError(null);
                    }}
                    className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
                  >
                    Cancel voucher
                  </button>
                )}
                {actions.canSubmit && (
                  <button
                    type="button"
                    onClick={() => {
                      setActionDialog({ mode: 'submit', voucher: selected });
                      setActionReason('');
                      setActionError(null);
                    }}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-white bg-indigo-600 hover:bg-indigo-700 rounded-md"
                  >
                    <Send className="w-3.5 h-3.5" aria-hidden="true" />
                    Submit for approval
                  </button>
                )}
                {actions.canReject && (
                  <button
                    type="button"
                    onClick={() => {
                      setActionDialog({ mode: 'reject', voucher: selected });
                      setActionReason('');
                      setActionError(null);
                    }}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-white bg-rose-700 hover:bg-rose-800 rounded-md"
                  >
                    <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                    Reject
                  </button>
                )}
                {actions.canApprove && (
                  <button
                    type="button"
                    onClick={() => {
                      setActionDialog({ mode: 'approve', voucher: selected });
                      setActionReason('');
                      setActionError(null);
                    }}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-md"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                    Approve
                  </button>
                )}
                {actions.canPay && (
                  <button
                    type="button"
                    onClick={() => {
                      setActionDialog({ mode: 'pay', voucher: selected });
                      setPayAccountId(selected.financialAccountId ?? '');
                      setPayMethod((selected.paymentMethod as PaymentMethod | null) ?? 'bank_transfer');
                      setPayRef(selected.paymentReference ?? '');
                      setActionDate(today);
                      setActionError(null);
                    }}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-white bg-indigo-600 hover:bg-indigo-700 rounded-md"
                  >
                    <Banknote className="w-3.5 h-3.5" aria-hidden="true" />
                    Pay approved voucher
                  </button>
                )}
                {actions.canReverse && (
                  <button
                    type="button"
                    onClick={() => {
                      setActionDialog({ mode: 'reverse', voucher: selected });
                      setActionReason('');
                      setActionDate(today);
                      setActionError(null);
                    }}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-white bg-purple-700 hover:bg-purple-800 rounded-md"
                  >
                    <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                    Request reversal
                  </button>
                )}
              </div>
            </div>
          </div>
        );
      })()}

      {actionDialog && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Confirm expense voucher action"
          className="fixed inset-0 z-[60] bg-slate-900/50 flex items-center justify-center p-4"
        >
          <form
            onSubmit={(e) => void handleConfirmAction(e)}
            className="bg-white border border-slate-200 rounded-lg p-6 w-full max-w-md space-y-4"
          >
            <h3 className="text-base font-semibold text-slate-900">
              {actionDialog.mode === 'pay'
                ? `Confirm payout: ${actionDialog.voucher.voucherNumber}`
                : actionDialog.mode === 'submit'
                  ? `Submit ${actionDialog.voucher.voucherNumber} for approval`
                  : actionDialog.mode === 'approve'
                    ? `Approve ${actionDialog.voucher.voucherNumber}`
                    : actionDialog.mode === 'reject'
                      ? `Reject ${actionDialog.voucher.voucherNumber}`
                      : actionDialog.mode === 'cancel'
                        ? `Cancel ${actionDialog.voucher.voucherNumber}`
                        : `Request reversal: ${actionDialog.voucher.voucherNumber}`}
            </h3>
            <div className="text-xs bg-slate-50 border border-slate-200 rounded p-2.5 space-y-0.5">
              <div>
                <span className="text-slate-500">Payee: </span>
                <span className="font-medium text-slate-900">{actionDialog.voucher.payeeName}</span>
              </div>
              <div>
                <span className="text-slate-500">Category: </span>
                <span className="text-slate-900">{actionDialog.voucher.categoryName}</span>
              </div>
              <div>
                <span className="text-slate-500">Amount: </span>
                <span className="font-mono font-semibold text-slate-900">
                  {money(actionDialog.voucher.amount)}
                </span>
              </div>
            </div>
            {actionError && (
              <div role="alert" className="p-2.5 text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-md">
                {actionError}
              </div>
            )}
            {actionDialog.mode === 'pay' ? (
              <div className="space-y-3">
                <div>
                  <label htmlFor="exp-pay-acc" className="block text-xs font-medium text-slate-700 mb-1">
                    Financial account *
                  </label>
                  <select
                    id="exp-pay-acc"
                    required
                    value={payAccountId}
                    onChange={(e) => setPayAccountId(e.target.value)}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
                  >
                    <option value="">Select active account</option>
                    {activeAccounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} ({a.code}) · {money(a.currentBalance)}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label htmlFor="exp-pay-method" className="block text-xs font-medium text-slate-700 mb-1">
                      Method *
                    </label>
                    <select
                      id="exp-pay-method"
                      required
                      value={payMethod}
                      onChange={(e) => setPayMethod(e.target.value as PaymentMethod)}
                      className="w-full px-2.5 py-2 text-xs border border-slate-300 rounded-md bg-white"
                    >
                      {PAYMENT_METHODS.map((m) => (
                        <option key={m} value={m}>
                          {labelize(m)}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="exp-pay-date" className="block text-xs font-medium text-slate-700 mb-1">
                      Payment date *
                    </label>
                    <input
                      id="exp-pay-date"
                      type="date"
                      required
                      value={actionDate}
                      onChange={(e) => setActionDate(e.target.value)}
                      className="w-full px-2.5 py-2 text-xs border border-slate-300 rounded-md"
                    />
                  </div>
                </div>
                <div>
                  <label htmlFor="exp-pay-ref" className="block text-xs font-medium text-slate-700 mb-1">
                    Payment reference (optional)
                  </label>
                  <input
                    id="exp-pay-ref"
                    maxLength={100}
                    value={payRef}
                    onChange={(e) => setPayRef(e.target.value)}
                    placeholder="Cheque / txn reference"
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
                  />
                </div>
              </div>
            ) : (
              <>
                {actionDialog.mode === 'reverse' && (
                  <div>
                    <label htmlFor="exp-rev-date" className="block text-xs font-medium text-slate-700 mb-1">
                      Reversal date
                    </label>
                    <input
                      id="exp-rev-date"
                      type="date"
                      required
                      value={actionDate}
                      onChange={(e) => setActionDate(e.target.value)}
                      className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
                    />
                  </div>
                )}
                <div>
                  <label htmlFor="exp-action-reason" className="block text-xs font-medium text-slate-700 mb-1">
                    {actionDialog.mode === 'reject' || actionDialog.mode === 'reverse'
                      ? 'Reason (mandatory) *'
                      : 'Notes (optional)'}
                  </label>
                  <textarea
                    id="exp-action-reason"
                    rows={3}
                    required={actionDialog.mode === 'reject' || actionDialog.mode === 'reverse'}
                    minLength={
                      actionDialog.mode === 'reject' || actionDialog.mode === 'reverse'
                        ? 3
                        : undefined
                    }
                    value={actionReason}
                    onChange={(e) => setActionReason(e.target.value)}
                    placeholder={
                      actionDialog.mode === 'reverse'
                        ? 'Explain why this paid voucher must be reversed...'
                        : actionDialog.mode === 'reject'
                          ? 'Mandatory rejection reason...'
                          : 'Optional notes...'
                    }
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
                  />
                </div>
              </>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => {
                  setActionDialog(null);
                  setActionReason('');
                  setActionError(null);
                }}
                className="px-3 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50"
              >
                Back
              </button>
              <button
                type="submit"
                disabled={submitting}
                className={`px-4 py-2 text-xs font-medium text-white rounded-md disabled:opacity-50 ${
                  actionDialog.mode === 'approve'
                    ? 'bg-emerald-700 hover:bg-emerald-800'
                    : actionDialog.mode === 'reverse'
                      ? 'bg-purple-700 hover:bg-purple-800'
                      : actionDialog.mode === 'reject' || actionDialog.mode === 'cancel'
                        ? 'bg-rose-700 hover:bg-rose-800'
                        : 'bg-indigo-600 hover:bg-indigo-700'
                }`}
              >
                {submitting
                  ? 'Processing...'
                  : actionDialog.mode === 'pay'
                    ? 'Confirm payout'
                    : `Confirm ${actionDialog.mode}`}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
