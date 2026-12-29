import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  CheckCircle2,
  Eye,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  X,
  XCircle,
} from 'lucide-react';
import type { AuthenticatedUser } from '../../../shared/schemas/auth.ts';
import {
  ACCOUNT_TRANSFER_STATUSES,
  type AccountTransferStatus,
} from '../../../shared/schemas/finance.ts';
import { apiRequest } from '../../lib/api.ts';
import {
  extractSafeErrorMessage,
  getStatusBadgeClass,
  getTransferAvailableActions,
  hasStage6dPermissionUi,
  validateTransferFormInput,
} from './stage6dHelpers.ts';
import {
  labelize,
  type AccountTransferDetailDto,
  type AccountTransferListItemDto,
  type FinancialAccountItem,
} from './types.ts';

interface AccountTransfersPanelProps {
  currentUser: AuthenticatedUser;
  today: string;
  money: (val: number | string) => string;
}

interface TransferCounts {
  total: number;
  pending_approval: number;
  executed: number;
  rejected: number;
  cancelled: number;
  reversed: number;
}

const PAGE_SIZE = 25;

export function AccountTransfersPanel({
  currentUser,
  today,
  money,
}: AccountTransfersPanelProps) {
  const canCreate = hasStage6dPermissionUi(currentUser, 'finance.transfers.create');
  const canReadAccounts =
    currentUser.role === 'admin' ||
    currentUser.permissions.includes('finance.accounts.read') ||
    hasStage6dPermissionUi(currentUser, 'finance.transfers.create');

  const [items, setItems] = useState<AccountTransferListItemDto[]>([]);
  const [total, setTotal] = useState(0);
  const [counts, setCounts] = useState<TransferCounts | null>(null);
  const [page, setPage] = useState(1);

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<AccountTransferStatus | ''>('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  const [accounts, setAccounts] = useState<FinancialAccountItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Create form state
  const [showCreate, setShowCreate] = useState(false);
  const [sourceAccountId, setSourceAccountId] = useState('');
  const [destinationAccountId, setDestinationAccountId] = useState('');
  const [amount, setAmount] = useState('');
  const [transferDate, setTransferDate] = useState(today);
  const [referenceNumber, setReferenceNumber] = useState('');
  const [reason, setReason] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  // Detail & action dialogs
  const [selected, setSelected] = useState<AccountTransferDetailDto | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [actionDialog, setActionDialog] = useState<{
    mode: 'approve' | 'reject' | 'cancel' | 'reverse';
    transfer: AccountTransferDetailDto;
  } | null>(null);
  const [actionReason, setActionReason] = useState('');
  const [actionDate, setActionDate] = useState(today);
  const [actionError, setActionError] = useState<string | null>(null);

  const activeAccounts = useMemo(
    () => accounts.filter((a) => a.status === 'active'),
    [accounts],
  );

  const loadAccounts = useCallback(async () => {
    if (!canReadAccounts) return;
    try {
      const res = await apiRequest<{ items: FinancialAccountItem[] }>('/api/finance/accounts');
      setAccounts(res.items);
    } catch {
      // Accounts selector will show empty state; do not obscure transfer list error.
    }
  }, [canReadAccounts]);

  const loadCounts = useCallback(async () => {
    try {
      const fetchTotal = (status?: AccountTransferStatus) => {
        const qs = new URLSearchParams({ page: '1', pageSize: '1' });
        if (status) qs.set('status', status);
        return apiRequest<{ total: number }>(`/api/finance/transfers?${qs.toString()}`).then(
          (r) => r.total,
        );
      };
      const [all, pending, executed, rejected, cancelled, reversed] = await Promise.all([
        fetchTotal(),
        fetchTotal('pending_approval'),
        fetchTotal('executed'),
        fetchTotal('rejected'),
        fetchTotal('cancelled'),
        fetchTotal('reversed'),
      ]);
      setCounts({
        total: all,
        pending_approval: pending,
        executed,
        rejected,
        cancelled,
        reversed,
      });
    } catch {
      setCounts(null);
    }
  }, []);

  const loadTransfers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        page: String(page),
        pageSize: String(PAGE_SIZE),
      });
      if (search.trim()) qs.set('search', search.trim());
      if (statusFilter) qs.set('status', statusFilter);
      if (dateFrom) qs.set('from', dateFrom);
      if (dateTo) qs.set('to', dateTo);
      const res = await apiRequest<{
        total: number;
        page: number;
        pageSize: number;
        items: AccountTransferListItemDto[];
      }>(`/api/finance/transfers?${qs.toString()}`);
      setItems(res.items);
      setTotal(res.total);
    } catch (err) {
      setError(extractSafeErrorMessage(err, 'Unable to load account transfers.'));
    } finally {
      setLoading(false);
    }
  }, [page, search, statusFilter, dateFrom, dateTo]);

  useEffect(() => {
    void loadTransfers();
  }, [loadTransfers]);

  useEffect(() => {
    void loadCounts();
    void loadAccounts();
  }, [loadCounts, loadAccounts]);

  // Escape closes dialogs cleanly for keyboard accessibility.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (actionDialog && !submitting) {
        setActionDialog(null);
        setActionReason('');
        setActionError(null);
      } else if (selected && !submitting) {
        setSelected(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [actionDialog, selected, submitting]);

  async function openDetail(id: string) {
    setDetailLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ transfer: AccountTransferDetailDto }>(
        `/api/finance/transfers/${id}`,
      );
      setSelected(res.transfer);
    } catch (err) {
      setError(extractSafeErrorMessage(err, 'Unable to load transfer details.'));
    } finally {
      setDetailLoading(false);
    }
  }

  async function handleCreateSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    setFormError(null);
    setError(null);
    setNotice(null);

    const validationErr = validateTransferFormInput({
      sourceAccountId,
      destinationAccountId,
      amount,
      transferDate,
      reason,
    });
    if (validationErr) {
      setFormError(validationErr);
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiRequest<{
        id: string;
        transferNumber: string;
        status: string;
        approvalRequestNumber?: string;
      }>('/api/finance/transfers', {
        method: 'POST',
        body: JSON.stringify({
          sourceAccountId,
          destinationAccountId,
          amount: amount.trim(),
          transferDate,
          referenceNumber: referenceNumber.trim() || null,
          reason: reason.trim(),
        }),
      });
      setNotice(
        `Transfer ${res.transferNumber} submitted (${labelize(res.status)})${
          res.approvalRequestNumber ? ` · Approval ${res.approvalRequestNumber}` : ''
        }. A second authorized user must approve before funds move.`,
      );
      setSourceAccountId('');
      setDestinationAccountId('');
      setAmount('');
      setReferenceNumber('');
      setReason('');
      setShowCreate(false);
      setPage(1);
      await Promise.all([loadTransfers(), loadCounts(), loadAccounts()]);
    } catch (err) {
      setFormError(extractSafeErrorMessage(err, 'Unable to submit transfer request.'));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleConfirmAction(e: React.FormEvent) {
    e.preventDefault();
    if (!actionDialog || submitting) return;
    setActionError(null);
    setError(null);
    setNotice(null);

    const trimmedReason = actionReason.trim();
    if ((actionDialog.mode === 'reject' || actionDialog.mode === 'reverse') && trimmedReason.length < 3) {
      setActionError('Provide a clear reason (minimum 3 characters).');
      return;
    }

    setSubmitting(true);
    try {
      const id = actionDialog.transfer.id;
      const num = actionDialog.transfer.transferNumber;
      if (actionDialog.mode === 'approve') {
        await apiRequest(`/api/finance/transfers/${id}/approve`, {
          method: 'POST',
          body: JSON.stringify({ reason: trimmedReason || null }),
        });
        setNotice(`Transfer ${num} approved and executed. Ledger and account balances updated.`);
      } else if (actionDialog.mode === 'reject') {
        await apiRequest(`/api/finance/transfers/${id}/reject`, {
          method: 'POST',
          body: JSON.stringify({ reason: trimmedReason }),
        });
        setNotice(`Transfer ${num} rejected.`);
      } else if (actionDialog.mode === 'cancel') {
        await apiRequest(`/api/finance/transfers/${id}/cancel`, {
          method: 'POST',
          body: JSON.stringify({ reason: trimmedReason || null }),
        });
        setNotice(`Transfer ${num} cancelled.`);
      } else {
        const res = await apiRequest<{ approvalRequestNumber?: string }>(
          `/api/finance/transfers/${id}/reverse`,
          {
            method: 'POST',
            body: JSON.stringify({ reason: trimmedReason, reversalDate: actionDate }),
          },
        );
        setNotice(
          `Reversal request submitted for ${num}${
            res.approvalRequestNumber ? ` (${res.approvalRequestNumber})` : ''
          }. A second authorized user must approve.`,
        );
      }
      setActionDialog(null);
      setActionReason('');
      await Promise.all([loadTransfers(), loadCounts(), loadAccounts(), openDetail(id)]);
    } catch (err) {
      setActionError(extractSafeErrorMessage(err, 'Unable to complete transfer action.'));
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
            <ArrowLeftRight className="w-5 h-5 text-indigo-600" aria-hidden="true" />
            Account transfers
          </h2>
          <p className="text-xs text-slate-600 mt-0.5">
            Maker/checker internal transfers between active cash, bank, and MFS accounts. Balances are derived server-side.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              void loadTransfers();
              void loadCounts();
              void loadAccounts();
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
                setShowCreate((v) => !v);
                setFormError(null);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-indigo-600 hover:bg-indigo-700 rounded-md"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              {showCreate ? 'Close form' : 'New transfer'}
            </button>
          )}
        </div>
      </div>

      {/* Authoritative count summary from backend total queries */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        {[
          { label: 'Total transfers', value: counts?.total },
          { label: 'Pending approval', value: counts?.pending_approval },
          { label: 'Executed', value: counts?.executed },
          { label: 'Rejected', value: counts?.rejected },
          { label: 'Cancelled', value: counts?.cancelled },
          { label: 'Reversed', value: counts?.reversed },
        ].map((metric) => (
          <div
            key={metric.label}
            className="bg-white border border-slate-200 rounded-lg px-3.5 py-2.5"
          >
            <p className="text-[11px] text-slate-500">{metric.label}</p>
            <p className="text-lg font-mono font-semibold tabular-nums text-slate-900 mt-0.5">
              {metric.value ?? '—'}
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

      {showCreate && canCreate && (
        <form
          onSubmit={(e) => void handleCreateSubmit(e)}
          className="bg-white border border-indigo-200 rounded-lg p-5 space-y-4"
        >
          <div className="flex items-center justify-between border-b border-slate-200 pb-2">
            <h3 className="text-sm font-semibold text-slate-900">Create transfer request</h3>
            <span className="text-[11px] text-slate-500">
              Submits as pending approval — no funds move until approved
            </span>
          </div>
          {formError && (
            <div role="alert" className="p-2.5 text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-md">
              {formError}
            </div>
          )}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            <div>
              <label htmlFor="trf-source" className="block text-xs font-medium text-slate-700 mb-1">
                Source account *
              </label>
              <select
                id="trf-source"
                required
                value={sourceAccountId}
                onChange={(e) => setSourceAccountId(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
              >
                <option value="">Select source account</option>
                {activeAccounts.map((acc) => (
                  <option
                    key={acc.id}
                    value={acc.id}
                    disabled={acc.id === destinationAccountId}
                  >
                    {acc.name} ({acc.code})
                    {acc.accountNumberMasked ? ` · ${acc.accountNumberMasked}` : ''}
                    {` · ${money(acc.currentBalance)}`}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="trf-dest" className="block text-xs font-medium text-slate-700 mb-1">
                Destination account *
              </label>
              <select
                id="trf-dest"
                required
                value={destinationAccountId}
                onChange={(e) => setDestinationAccountId(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
              >
                <option value="">Select destination account</option>
                {activeAccounts.map((acc) => (
                  <option key={acc.id} value={acc.id} disabled={acc.id === sourceAccountId}>
                    {acc.name} ({acc.code})
                    {acc.accountNumberMasked ? ` · ${acc.accountNumberMasked}` : ''}
                    {` · ${money(acc.currentBalance)}`}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="trf-amount" className="block text-xs font-medium text-slate-700 mb-1">
                Amount (BDT) *
              </label>
              <input
                id="trf-amount"
                type="text"
                inputMode="decimal"
                required
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="0.00"
                className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label htmlFor="trf-date" className="block text-xs font-medium text-slate-700 mb-1">
                Transfer date *
              </label>
              <input
                id="trf-date"
                type="date"
                required
                value={transferDate}
                onChange={(e) => setTransferDate(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label htmlFor="trf-ref" className="block text-xs font-medium text-slate-700 mb-1">
                Reference (optional)
              </label>
              <input
                id="trf-ref"
                type="text"
                maxLength={100}
                value={referenceNumber}
                onChange={(e) => setReferenceNumber(e.target.value)}
                placeholder="Deposit slip / bank ref"
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label htmlFor="trf-reason" className="block text-xs font-medium text-slate-700 mb-1">
                Reason *
              </label>
              <input
                id="trf-reason"
                type="text"
                required
                minLength={3}
                maxLength={400}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="e.g. Deposit cash receipts to bank"
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
              />
            </div>
          </div>
          <p className="text-[11px] text-slate-500">
            Account sufficiency and negative-balance policy are validated authoritatively by the server during approval execution.
          </p>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={() => setShowCreate(false)}
              className="px-3 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-xs font-medium text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 rounded-md"
            >
              {submitting ? 'Submitting...' : 'Submit for approval'}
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
            aria-label="Search account transfers"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Search number, ref, reason..."
            className="w-full pl-8 pr-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
          />
        </div>
        <select
          aria-label="Filter transfer status"
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value as AccountTransferStatus | '');
            setPage(1);
          }}
          className="px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
        >
          <option value="">All statuses</option>
          {ACCOUNT_TRANSFER_STATUSES.map((s) => (
            <option key={s} value={s}>
              {labelize(s)}
            </option>
          ))}
        </select>
        <input
          type="date"
          aria-label="Filter transfers from date"
          value={dateFrom}
          onChange={(e) => {
            setDateFrom(e.target.value);
            setPage(1);
          }}
          className="px-2.5 py-2 text-xs border border-slate-300 rounded-md bg-white"
        />
        <input
          type="date"
          aria-label="Filter transfers to date"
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
          <p className="p-6 text-sm text-slate-500">Loading account transfers...</p>
        ) : items.length === 0 ? (
          <p className="p-6 text-sm text-slate-500">
            No account transfers match the selected filters.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="px-4 py-2.5">Transfer #</th>
                  <th className="px-4 py-2.5">Source → Destination</th>
                  <th className="px-4 py-2.5 text-right">Amount</th>
                  <th className="px-4 py-2.5">Date</th>
                  <th className="px-4 py-2.5">Requester</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5">Approval / Journal</th>
                  <th className="px-4 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {items.map((t) => (
                  <tr key={t.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 font-mono font-medium text-slate-900 whitespace-nowrap">
                      {t.transferNumber}
                      {t.referenceNumber && (
                        <span className="block text-[11px] font-normal text-slate-500">
                          Ref: {t.referenceNumber}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <span className="font-medium text-slate-900">{t.sourceAccountName}</span>
                      <span className="text-slate-400 mx-1.5">→</span>
                      <span className="font-medium text-slate-900">{t.destinationAccountName}</span>
                      <span className="block text-[11px] font-mono text-slate-500">
                        {t.sourceAccountCode} → {t.destinationAccountCode}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums text-slate-900 whitespace-nowrap">
                      {money(t.amount)}
                    </td>
                    <td className="px-4 py-3 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                      {t.transferDate}
                    </td>
                    <td className="px-4 py-3 text-slate-700">
                      {t.requestedByName ?? 'Unknown'}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <span
                        className={`inline-flex px-2 py-0.5 text-[10px] font-medium uppercase rounded border ${getStatusBadgeClass(
                          t.status,
                        )}`}
                      >
                        {labelize(t.status)}
                      </span>
                    </td>
                    <td className="px-4 py-3 font-mono text-[11px] text-slate-600 whitespace-nowrap">
                      <div>{t.approvalRequestNumber ?? '—'}</div>
                      {t.journalEntryNumber && (
                        <div className="text-emerald-700">{t.journalEntryNumber}</div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => void openDetail(t.id)}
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
            Showing {items.length} of {total} transfer(s)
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
            Loading transfer details...
          </div>
        </div>
      )}

      {selected && (() => {
        const actions = getTransferAvailableActions(selected, currentUser);
        return (
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Transfer ${selected.transferNumber} details`}
            className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4"
          >
            <div className="bg-white border border-slate-200 rounded-lg p-6 w-full max-w-2xl max-h-[88vh] overflow-y-auto space-y-4">
              <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-3">
                <div>
                  <h3 className="text-base font-semibold text-slate-900 font-mono">
                    {selected.transferNumber}
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Transfer date: {selected.transferDate} · Status:{' '}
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
                  aria-label="Close transfer details"
                  onClick={() => setSelected(null)}
                  className="p-1 text-slate-500 hover:text-slate-900"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs bg-slate-50 border border-slate-200 rounded-md p-3.5">
                <div>
                  <span className="text-slate-500 block">Source account</span>
                  <span className="font-medium text-slate-900">
                    {selected.sourceAccountName} ({selected.sourceAccountCode})
                  </span>
                  {selected.sourceAccountMasked && (
                    <span className="block font-mono text-slate-500">
                      {selected.sourceAccountMasked}
                    </span>
                  )}
                </div>
                <div>
                  <span className="text-slate-500 block">Destination account</span>
                  <span className="font-medium text-slate-900">
                    {selected.destinationAccountName} ({selected.destinationAccountCode})
                  </span>
                  {selected.destinationAccountMasked && (
                    <span className="block font-mono text-slate-500">
                      {selected.destinationAccountMasked}
                    </span>
                  )}
                </div>
                <div>
                  <span className="text-slate-500 block">Amount</span>
                  <span className="font-mono text-sm font-semibold text-slate-900">
                    {money(selected.amount)}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">Reference number</span>
                  <span className="font-mono text-slate-800">
                    {selected.referenceNumber ?? '—'}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">Requested by</span>
                  <span className="text-slate-800">
                    {selected.requestedByName ?? 'Unknown'} ({selected.requestedAt.slice(0, 10)})
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">Approved / Executed by</span>
                  <span className="text-slate-800">
                    {selected.approvedByName ?? '—'}
                    {selected.executedAt ? ` (${selected.executedAt.slice(0, 10)})` : ''}
                  </span>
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
              </div>

              <div className="text-xs">
                <span className="text-slate-500 font-medium block mb-1">Reason</span>
                <p className="p-2.5 bg-slate-50 border border-slate-200 rounded text-slate-800">
                  {selected.reason}
                </p>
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

              {selected.transactions.length > 0 && (
                <div className="text-xs space-y-1.5">
                  <p className="font-medium text-slate-700">Account ledger postings</p>
                  <div className="border border-slate-200 rounded-md overflow-hidden">
                    <table className="w-full text-left text-[11px]">
                      <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                        <tr>
                          <th className="px-3 py-1.5">Date</th>
                          <th className="px-3 py-1.5">Type</th>
                          <th className="px-3 py-1.5">Description</th>
                          <th className="px-3 py-1.5 text-right">Signed Amount</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {selected.transactions.map((tx) => (
                          <tr key={tx.id}>
                            <td className="px-3 py-1.5 font-mono text-slate-500">
                              {tx.transactionDate}
                            </td>
                            <td className="px-3 py-1.5 text-slate-700">
                              {labelize(tx.sourceType)}
                            </td>
                            <td className="px-3 py-1.5 text-slate-700">{tx.description}</td>
                            <td
                              className={`px-3 py-1.5 text-right font-mono font-medium ${
                                tx.direction === 'inflow' ? 'text-emerald-700' : 'text-rose-700'
                              }`}
                            >
                              {tx.direction === 'inflow' ? `+${money(tx.amount)}` : money(tx.amount)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {actions.isSelfRequest && selected.status === 'pending_approval' && (
                <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded p-2.5">
                  You submitted this transfer request. A second distinct authorized user must approve or reject it.
                </p>
              )}

              <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-slate-200">
                {actions.canCancel && (
                  <button
                    type="button"
                    onClick={() => {
                      setActionDialog({ mode: 'cancel', transfer: selected });
                      setActionReason('');
                      setActionError(null);
                    }}
                    className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
                  >
                    Cancel request
                  </button>
                )}
                {actions.canReject && (
                  <button
                    type="button"
                    onClick={() => {
                      setActionDialog({ mode: 'reject', transfer: selected });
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
                      setActionDialog({ mode: 'approve', transfer: selected });
                      setActionReason('');
                      setActionError(null);
                    }}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-md"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                    Approve & execute
                  </button>
                )}
                {actions.canReverse && (
                  <button
                    type="button"
                    onClick={() => {
                      setActionDialog({ mode: 'reverse', transfer: selected });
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
          aria-label="Confirm transfer action"
          className="fixed inset-0 z-[60] bg-slate-900/50 flex items-center justify-center p-4"
        >
          <form
            onSubmit={(e) => void handleConfirmAction(e)}
            className="bg-white border border-slate-200 rounded-lg p-6 w-full max-w-md space-y-4"
          >
            <h3 className="text-base font-semibold text-slate-900">
              {actionDialog.mode === 'approve'
                ? `Approve & execute ${actionDialog.transfer.transferNumber}`
                : actionDialog.mode === 'reject'
                  ? `Reject ${actionDialog.transfer.transferNumber}`
                  : actionDialog.mode === 'cancel'
                    ? `Cancel ${actionDialog.transfer.transferNumber}`
                    : `Request reversal of ${actionDialog.transfer.transferNumber}`}
            </h3>
            <p className="text-xs text-slate-600">
              {actionDialog.transfer.sourceAccountCode} →{' '}
              {actionDialog.transfer.destinationAccountCode} ·{' '}
              <span className="font-mono font-semibold text-slate-900">
                {money(actionDialog.transfer.amount)}
              </span>
            </p>
            {actionError && (
              <div role="alert" className="p-2.5 text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-md">
                {actionError}
              </div>
            )}
            {actionDialog.mode === 'reverse' && (
              <div>
                <label htmlFor="trf-rev-date" className="block text-xs font-medium text-slate-700 mb-1">
                  Reversal date
                </label>
                <input
                  id="trf-rev-date"
                  type="date"
                  required
                  value={actionDate}
                  onChange={(e) => setActionDate(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
                />
              </div>
            )}
            <div>
              <label htmlFor="trf-action-reason" className="block text-xs font-medium text-slate-700 mb-1">
                {actionDialog.mode === 'reject' || actionDialog.mode === 'reverse'
                  ? 'Reason (mandatory) *'
                  : 'Notes (optional)'}
              </label>
              <textarea
                id="trf-action-reason"
                rows={3}
                required={actionDialog.mode === 'reject' || actionDialog.mode === 'reverse'}
                minLength={
                  actionDialog.mode === 'reject' || actionDialog.mode === 'reverse' ? 3 : undefined
                }
                value={actionReason}
                onChange={(e) => setActionReason(e.target.value)}
                placeholder={
                  actionDialog.mode === 'reverse'
                    ? 'Explain why this executed transfer must be reversed...'
                    : actionDialog.mode === 'reject'
                      ? 'Mandatory rejection reason...'
                      : 'Optional notes...'
                }
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
              />
            </div>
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
                      : 'bg-rose-700 hover:bg-rose-800'
                }`}
              >
                {submitting ? 'Processing...' : `Confirm ${actionDialog.mode}`}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
