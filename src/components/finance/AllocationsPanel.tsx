import { useCallback, useEffect, useState } from 'react';
import { Eye, RefreshCw, X } from 'lucide-react';
import type { AuthenticatedUser } from '../../../shared/schemas/auth.ts';
import { ApiClientError, apiRequest } from '../../lib/api.ts';
import {
  labelize,
  type AllocationDetailDto,
  type AllocationListItemDto,
} from './types.ts';

interface AllocationsPanelProps {
  currentUser: AuthenticatedUser;
  money: (value: string | number) => string;
}

export function AllocationsPanel({ currentUser, money }: AllocationsPanelProps) {
  const isFamily = currentUser.role === 'student' || currentUser.role === 'parent';
  const canView =
    !isFamily &&
    (currentUser.role === 'admin' ||
      currentUser.permissions.includes('finance.reports.read') ||
      currentUser.permissions.includes('finance.payments.record'));

  const [items, setItems] = useState<AllocationListItemDto[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [detail, setDetail] = useState<AllocationDetailDto['allocation'] | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const loadAllocations = useCallback(async () => {
    if (!canView) return;
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ page: String(page), pageSize: '25' });
      if (statusFilter) qs.set('status', statusFilter);
      if (fromDate) qs.set('from', fromDate);
      if (toDate) qs.set('to', toDate);
      const res = await apiRequest<{
        total: number;
        items: AllocationListItemDto[];
      }>(`/api/finance/allocations?${qs.toString()}`);
      setItems(res.items);
      setTotal(res.total);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load allocations.');
    } finally {
      setLoading(false);
    }
  }, [canView, page, statusFilter, fromDate, toDate]);

  useEffect(() => {
    void loadAllocations();
  }, [loadAllocations]);

  async function openDetail(id: string) {
    setDetailLoading(true);
    setError(null);
    try {
      const res = await apiRequest<AllocationDetailDto>(`/api/finance/allocations/${id}`);
      setDetail(res.allocation);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load allocation details.');
    } finally {
      setDetailLoading(false);
    }
  }

  if (!canView) {
    return (
      <div className="p-6 bg-white border border-slate-200 rounded-lg text-sm text-slate-600">
        School-wide allocations are restricted to authorized finance staff.
      </div>
    );
  }

  const totalPages = Math.max(1, Math.ceil(total / 25));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Payment &amp; Wallet Allocations</h2>
          <p className="text-xs text-slate-600 mt-0.5">
            Audit multi-invoice and category/item-level allocations from confirmed payments and
            student credit wallets. To allocate an unallocated receipt, open its detail view in
            Payment History.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadAllocations()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
        >
          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
          Refresh
        </button>
      </div>

      <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap gap-3 items-center">
        <select
          aria-label="Filter allocation status"
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value);
            setPage(1);
          }}
          className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
        >
          <option value="">All statuses</option>
          <option value="active">Active</option>
          <option value="reversed">Reversed</option>
        </select>
        <input
          type="date"
          aria-label="From date"
          value={fromDate}
          onChange={(e) => {
            setFromDate(e.target.value);
            setPage(1);
          }}
          className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md"
        />
        <input
          type="date"
          aria-label="To date"
          value={toDate}
          onChange={(e) => {
            setToDate(e.target.value);
            setPage(1);
          }}
          className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md"
        />
        <span className="text-xs font-mono text-slate-500 ml-auto tabular-nums">
          {total} allocation(s)
        </span>
      </div>

      {error && (
        <div className="p-3 text-sm text-rose-800 bg-rose-50 border border-rose-200 rounded-md">
          {error}
        </div>
      )}

      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        {loading ? (
          <div className="p-6 space-y-2">
            <div className="h-4 bg-slate-100 rounded animate-pulse w-full" />
            <div className="h-4 bg-slate-100 rounded animate-pulse w-3/4" />
          </div>
        ) : items.length === 0 ? (
          <p className="p-8 text-center text-xs text-slate-500">
            No allocations match the selected filter.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Date</th>
                  <th className="px-4 py-2.5 font-medium">Student</th>
                  <th className="px-4 py-2.5 font-medium">Source / Receipt</th>
                  <th className="px-4 py-2.5 font-medium text-right">Items</th>
                  <th className="px-4 py-2.5 font-medium text-right">Total Allocated</th>
                  <th className="px-4 py-2.5 font-medium">Journal</th>
                  <th className="px-4 py-2.5 font-medium">Status</th>
                  <th className="px-4 py-2.5 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.map((a) => (
                  <tr key={a.id} className="hover:bg-slate-50">
                    <td className="px-4 py-2.5 font-mono text-slate-600 whitespace-nowrap">
                      {a.allocationDate}
                    </td>
                    <td className="px-4 py-2.5">
                      <span className="font-medium text-slate-900">{a.studentName}</span>
                      <span className="block text-[10px] font-mono text-slate-500">
                        {a.studentCode}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-slate-700">
                      {labelize(a.sourceType)}
                      {a.receiptNumber && (
                        <span className="block font-mono text-[10px] text-slate-500">
                          {a.receiptNumber}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-600">
                      {a.itemCount}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono font-semibold tabular-nums text-slate-900">
                      {money(a.totalAllocatedAmount)}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-slate-500">
                      {a.journalEntryNumber ?? '—'}
                    </td>
                    <td className="px-4 py-2.5">
                      <span
                        className={`inline-block px-1.5 py-0.5 text-[10px] font-medium uppercase rounded border ${
                          a.status === 'reversed'
                            ? 'bg-rose-50 text-rose-800 border-rose-200'
                            : 'bg-emerald-50 text-emerald-800 border-emerald-200'
                        }`}
                      >
                        {labelize(a.status)}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => void openDetail(a.id)}
                        className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-indigo-700 bg-indigo-50 border border-indigo-200 rounded hover:bg-indigo-100"
                      >
                        <Eye className="w-3 h-3" aria-hidden="true" />
                        Inspect
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {totalPages > 1 && (
          <div className="px-4 py-2.5 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
            <span>
              Page {page} of {totalPages}
            </span>
            <div className="flex gap-1.5">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="px-2.5 py-1 border border-slate-300 rounded disabled:opacity-40"
              >
                Prev
              </button>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="px-2.5 py-1 border border-slate-300 rounded disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </section>

      {(detailLoading || detail) && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
        >
          <div className="bg-white border border-slate-200 rounded-lg shadow-xl max-w-2xl w-full p-6 space-y-4 max-h-[85vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-2 border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-base font-semibold text-slate-900">Allocation Breakdown</h3>
                {detail && (
                  <p className="text-xs text-slate-500">
                    {detail.studentName} ({detail.studentCode}) · {detail.allocationDate} ·{' '}
                    {labelize(detail.sourceType)}
                  </p>
                )}
              </div>
              <button
                type="button"
                aria-label="Close allocation details"
                onClick={() => setDetail(null)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>

            {detailLoading || !detail ? (
              <p className="text-sm text-slate-500">Loading items...</p>
            ) : (
              <>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs bg-slate-50 border border-slate-200 rounded p-3">
                  <div>
                    <span className="text-slate-500 block">Total</span>
                    <span className="font-mono font-bold text-slate-900">
                      {money(detail.totalAllocatedAmount)}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Receipt</span>
                    <span className="font-mono text-slate-900">{detail.receiptNumber ?? 'Wallet'}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Journal</span>
                    <span className="font-mono text-slate-900">
                      {detail.journalEntryNumber ?? '—'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Status</span>
                    <span className="font-medium text-slate-900">{labelize(detail.status)}</span>
                  </div>
                </div>

                {detail.reversalReason && (
                  <p className="text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded p-2.5">
                    <strong>Reversed:</strong> {detail.reversalReason}
                  </p>
                )}

                <div className="border border-slate-200 rounded overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <tr>
                        <th className="px-3 py-2 font-medium">Invoice</th>
                        <th className="px-3 py-2 font-medium">Category / Line Item</th>
                        <th className="px-3 py-2 font-medium text-right">Amount</th>
                        <th className="px-3 py-2 font-medium">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {detail.items.map((it) => (
                        <tr key={it.id}>
                          <td className="px-3 py-2 font-mono text-slate-900">{it.invoiceNumber}</td>
                          <td className="px-3 py-2">
                            <span className="font-medium text-slate-800">
                              {it.feeCategoryName ?? 'Uncategorized'}
                            </span>
                            <span className="block text-[11px] text-slate-500">{it.description}</span>
                          </td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums font-semibold text-slate-900">
                            {money(it.allocatedAmount)}
                          </td>
                          <td className="px-3 py-2 text-slate-600">{labelize(it.status)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
