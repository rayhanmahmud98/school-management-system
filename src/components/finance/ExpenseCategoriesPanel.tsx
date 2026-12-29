import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pencil, Plus, Power, RefreshCw, Search, Tag } from 'lucide-react';
import type { AuthenticatedUser } from '../../../shared/schemas/auth.ts';
import type { ExpenseCategoryStatus } from '../../../shared/schemas/finance.ts';
import { apiRequest } from '../../lib/api.ts';
import {
  extractSafeErrorMessage,
  filterEligibleExpenseLedgerAccounts,
  getStatusBadgeClass,
  hasStage6dPermissionUi,
  validateExpenseCategoryFormInput,
} from './stage6dHelpers.ts';
import { labelize, type ExpenseCategoryItemDto, type LedgerAccountItem } from './types.ts';

interface ExpenseCategoriesPanelProps {
  currentUser: AuthenticatedUser;
}

export function ExpenseCategoriesPanel({ currentUser }: ExpenseCategoriesPanelProps) {
  const canManage = hasStage6dPermissionUi(currentUser, 'finance.expenses.categories.manage');
  const canLoadLedger =
    currentUser.role === 'admin' ||
    currentUser.permissions.includes('finance.reports.read') ||
    canManage;

  const [categories, setCategories] = useState<ExpenseCategoryItemDto[]>([]);
  const [ledgerAccounts, setLedgerAccounts] = useState<LedgerAccountItem[]>([]);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<ExpenseCategoryStatus | ''>('');

  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Create form
  const [showCreate, setShowCreate] = useState(false);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [ledgerAccountId, setLedgerAccountId] = useState('');
  const [description, setDescription] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  // Edit dialog (code is strictly immutable per migration 016 trigger)
  const [editing, setEditing] = useState<ExpenseCategoryItemDto | null>(null);
  const [editName, setEditName] = useState('');
  const [editLedgerId, setEditLedgerId] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editError, setEditError] = useState<string | null>(null);

  // Activate/deactivate confirmation dialog
  const [toggling, setToggling] = useState<ExpenseCategoryItemDto | null>(null);

  const eligibleExpenseAccounts = useMemo(
    () => filterEligibleExpenseLedgerAccounts(ledgerAccounts),
    [ledgerAccounts],
  );
  const eligibleLedgerIds = useMemo(
    () => new Set(eligibleExpenseAccounts.map((a) => a.id)),
    [eligibleExpenseAccounts],
  );

  const loadCategories = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (statusFilter) qs.set('status', statusFilter);
      if (search.trim()) qs.set('search', search.trim());
      const res = await apiRequest<{ items: ExpenseCategoryItemDto[] }>(
        `/api/finance/expenses/categories?${qs.toString()}`,
      );
      setCategories(res.items);
    } catch (err) {
      setError(extractSafeErrorMessage(err, 'Unable to load expense categories.'));
    } finally {
      setLoading(false);
    }
  }, [statusFilter, search]);

  const loadLedger = useCallback(async () => {
    if (!canLoadLedger) return;
    try {
      const res = await apiRequest<{ items: LedgerAccountItem[] }>(
        '/api/finance/ledger/accounts?type=expense&active=true',
      );
      setLedgerAccounts(res.items);
    } catch {
      // Backend still validates ledger mapping authoritatively.
    }
  }, [canLoadLedger]);

  useEffect(() => {
    void loadCategories();
  }, [loadCategories]);

  useEffect(() => {
    void loadLedger();
  }, [loadLedger]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || submitting) return;
      if (toggling) setToggling(null);
      else if (editing) setEditing(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [toggling, editing, submitting]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    setFormError(null);
    setNotice(null);

    const validationErr = validateExpenseCategoryFormInput(
      { code, name, ledgerAccountId },
      {
        isEdit: false,
        eligibleLedgerIds: eligibleExpenseAccounts.length > 0 ? eligibleLedgerIds : undefined,
      },
    );
    if (validationErr) {
      setFormError(validationErr);
      return;
    }

    setSubmitting(true);
    try {
      await apiRequest('/api/finance/expenses/categories', {
        method: 'POST',
        body: JSON.stringify({
          code: code.trim(),
          name: name.trim(),
          ledgerAccountId,
          description: description.trim() || null,
        }),
      });
      setNotice(`Expense category "${name.trim()}" created.`);
      setCode('');
      setName('');
      setLedgerAccountId('');
      setDescription('');
      setShowCreate(false);
      await loadCategories();
    } catch (err) {
      setFormError(extractSafeErrorMessage(err, 'Unable to create expense category.'));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSaveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editing || submitting) return;
    setEditError(null);
    setNotice(null);

    const validationErr = validateExpenseCategoryFormInput(
      { name: editName, ledgerAccountId: editLedgerId },
      {
        isEdit: true,
        eligibleLedgerIds: eligibleExpenseAccounts.length > 0 ? eligibleLedgerIds : undefined,
      },
    );
    if (validationErr) {
      setEditError(validationErr);
      return;
    }

    setSubmitting(true);
    try {
      await apiRequest(`/api/finance/expenses/categories/${editing.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: editName.trim(),
          ledgerAccountId: editLedgerId,
          description: editDescription.trim() || null,
        }),
      });
      setNotice(`Expense category ${editing.code} updated.`);
      setEditing(null);
      await loadCategories();
    } catch (err) {
      setEditError(extractSafeErrorMessage(err, 'Unable to update expense category.'));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleConfirmToggle() {
    if (!toggling || submitting) return;
    setSubmitting(true);
    setError(null);
    setNotice(null);
    const nextStatus: ExpenseCategoryStatus = toggling.status === 'active' ? 'inactive' : 'active';
    try {
      await apiRequest(`/api/finance/expenses/categories/${toggling.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      setNotice(
        `Expense category ${toggling.code} is now ${nextStatus}. Historical vouchers are preserved.`,
      );
      setToggling(null);
      await loadCategories();
    } catch (err) {
      setError(extractSafeErrorMessage(err, 'Unable to update category status.'));
      setToggling(null);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-900 flex items-center gap-2">
            <Tag className="w-5 h-5 text-indigo-600" aria-hidden="true" />
            Expense categories
          </h2>
          <p className="text-xs text-slate-600 mt-0.5">
            Map institutional expense categories to active, non-control expense ledger accounts. Category codes are immutable once created.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              void loadCategories();
              void loadLedger();
            }}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            Refresh
          </button>
          {canManage && (
            <button
              type="button"
              onClick={() => {
                setShowCreate((v) => !v);
                setFormError(null);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-indigo-600 hover:bg-indigo-700 rounded-md"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              {showCreate ? 'Close form' : 'New category'}
            </button>
          )}
        </div>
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

      {showCreate && canManage && (
        <form
          onSubmit={(e) => void handleCreate(e)}
          className="bg-white border border-indigo-200 rounded-lg p-5 space-y-4"
        >
          <h3 className="text-sm font-semibold text-slate-900">Create expense category</h3>
          {formError && (
            <div role="alert" className="p-2.5 text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-md">
              {formError}
            </div>
          )}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
            <div>
              <label htmlFor="exp-cat-code" className="block text-xs font-medium text-slate-700 mb-1">
                Category code (immutable) *
              </label>
              <input
                id="exp-cat-code"
                required
                minLength={2}
                maxLength={30}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="e.g. UTIL-ELEC"
                className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label htmlFor="exp-cat-name" className="block text-xs font-medium text-slate-700 mb-1">
                Category name *
              </label>
              <input
                id="exp-cat-name"
                required
                minLength={2}
                maxLength={120}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Electricity"
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label htmlFor="exp-cat-ledger" className="block text-xs font-medium text-slate-700 mb-1">
                Expense ledger account *
              </label>
              <select
                id="exp-cat-ledger"
                required
                value={ledgerAccountId}
                onChange={(e) => setLedgerAccountId(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
              >
                <option value="">Select active expense account</option>
                {eligibleExpenseAccounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.code} — {acc.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="exp-cat-desc" className="block text-xs font-medium text-slate-700 mb-1">
                Description (optional)
              </label>
              <input
                id="exp-cat-desc"
                maxLength={300}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Usage notes"
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
              />
            </div>
          </div>
          {eligibleExpenseAccounts.length === 0 && (
            <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded p-2">
              No active non-control expense ledger accounts were loaded. Only active expense accounts (not assets, liabilities, equity, revenue, or control accounts) are accepted by the server.
            </p>
          )}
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
              {submitting ? 'Saving...' : 'Create category'}
            </button>
          </div>
        </form>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[200px] max-w-xs">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" aria-hidden="true" />
          <input
            type="search"
            aria-label="Search expense categories"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search code or name..."
            className="w-full pl-8 pr-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
          />
        </div>
        <select
          aria-label="Filter expense category status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as ExpenseCategoryStatus | '')}
          className="px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
        >
          <option value="">All statuses</option>
          <option value="active">Active</option>
          <option value="inactive">Inactive</option>
        </select>
      </div>

      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        {loading ? (
          <p className="p-6 text-sm text-slate-500">Loading expense categories...</p>
        ) : categories.length === 0 ? (
          <p className="p-6 text-sm text-slate-500">
            No expense categories match the selected filters.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="px-4 py-2.5">Code</th>
                  <th className="px-4 py-2.5">Name & Description</th>
                  <th className="px-4 py-2.5">Mapped Expense GL Account</th>
                  <th className="px-4 py-2.5 text-right">Vouchers</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5">Updated</th>
                  {canManage && <th className="px-4 py-2.5 text-right">Actions</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {categories.map((cat) => (
                  <tr key={cat.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 font-mono font-medium text-slate-900 whitespace-nowrap">
                      {cat.code}
                    </td>
                    <td className="px-4 py-3">
                      <span className="font-medium text-slate-900">{cat.name}</span>
                      {cat.description && (
                        <span className="block text-[11px] text-slate-500">{cat.description}</span>
                      )}
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-700">
                      {cat.ledgerAccountCode} ·{' '}
                      <span className="font-sans text-slate-600">{cat.ledgerAccountName}</span>
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700">
                      {cat.voucherCount}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <span
                        className={`inline-flex px-2 py-0.5 text-[10px] font-medium uppercase rounded border ${getStatusBadgeClass(
                          cat.status,
                        )}`}
                      >
                        {labelize(cat.status)}
                      </span>
                    </td>
                    <td className="px-4 py-3 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                      {cat.updatedAt.slice(0, 10)}
                    </td>
                    {canManage && (
                      <td className="px-4 py-3 text-right whitespace-nowrap space-x-2">
                        <button
                          type="button"
                          onClick={() => {
                            setEditing(cat);
                            setEditName(cat.name);
                            setEditLedgerId(cat.ledgerAccountId);
                            setEditDescription(cat.description ?? '');
                            setEditError(null);
                          }}
                          className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-700 bg-white border border-slate-300 rounded hover:bg-slate-50"
                        >
                          <Pencil className="w-3 h-3" aria-hidden="true" />
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => setToggling(cat)}
                          className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded border ${
                            cat.status === 'active'
                              ? 'text-amber-800 bg-amber-50 border-amber-200 hover:bg-amber-100'
                              : 'text-emerald-800 bg-emerald-50 border-emerald-200 hover:bg-emerald-100'
                          }`}
                        >
                          <Power className="w-3 h-3" aria-hidden="true" />
                          {cat.status === 'active' ? 'Deactivate' : 'Activate'}
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {editing && canManage && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Edit expense category ${editing.code}`}
          className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4"
        >
          <form
            onSubmit={(e) => void handleSaveEdit(e)}
            className="bg-white border border-slate-200 rounded-lg p-6 w-full max-w-md space-y-4"
          >
            <h3 className="text-base font-semibold text-slate-900">
              Edit expense category
            </h3>
            {editError && (
              <div role="alert" className="p-2.5 text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-md">
                {editError}
              </div>
            )}
            <div>
              <span className="block text-xs font-medium text-slate-500 mb-1">
                Category code (immutable for audit history)
              </span>
              <div className="px-3 py-2 text-xs font-mono bg-slate-100 border border-slate-200 rounded-md text-slate-700">
                {editing.code}
              </div>
            </div>
            <div>
              <label htmlFor="edit-exp-cat-name" className="block text-xs font-medium text-slate-700 mb-1">
                Category name *
              </label>
              <input
                id="edit-exp-cat-name"
                required
                minLength={2}
                maxLength={120}
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label htmlFor="edit-exp-cat-ledger" className="block text-xs font-medium text-slate-700 mb-1">
                Mapped expense ledger account *
              </label>
              <select
                id="edit-exp-cat-ledger"
                required
                value={editLedgerId}
                onChange={(e) => setEditLedgerId(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
              >
                {eligibleExpenseAccounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.code} — {acc.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="edit-exp-cat-desc" className="block text-xs font-medium text-slate-700 mb-1">
                Description
              </label>
              <input
                id="edit-exp-cat-desc"
                maxLength={300}
                value={editDescription}
                onChange={(e) => setEditDescription(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
              />
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setEditing(null)}
                className="px-3 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-4 py-2 text-xs font-medium text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 rounded-md"
              >
                {submitting ? 'Saving...' : 'Save changes'}
              </button>
            </div>
          </form>
        </div>
      )}

      {toggling && canManage && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Confirm category status change"
          className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4"
        >
          <div className="bg-white border border-slate-200 rounded-lg p-6 w-full max-w-md space-y-4">
            <h3 className="text-base font-semibold text-slate-900">
              {toggling.status === 'active' ? 'Deactivate' : 'Activate'} category {toggling.code}?
            </h3>
            <p className="text-xs text-slate-600">
              {toggling.status === 'active'
                ? 'Inactive categories cannot be selected on new expense vouchers or submitted for approval. Historical vouchers remain preserved and visible in reports.'
                : 'Reactivating this category allows it to be selected on new expense vouchers. The server will re-verify its mapped expense ledger account.'}
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setToggling(null)}
                className="px-3 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleConfirmToggle()}
                className={`px-4 py-2 text-xs font-medium text-white rounded-md disabled:opacity-50 ${
                  toggling.status === 'active'
                    ? 'bg-amber-700 hover:bg-amber-800'
                    : 'bg-emerald-700 hover:bg-emerald-800'
                }`}
              >
                {submitting
                  ? 'Updating...'
                  : toggling.status === 'active'
                    ? 'Confirm deactivate'
                    : 'Confirm activate'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
