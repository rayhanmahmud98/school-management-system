import { useCallback, useEffect, useState } from 'react';
import {
  FileText,
  History,
  Printer,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  UserCheck,
  X,
} from 'lucide-react';
import type { AuthenticatedUser } from '../../../shared/schemas/auth.ts';
import { ApiClientError, apiRequest } from '../../lib/api.ts';
import {
  labelize,
  type ReceiptDetailDto,
  type ReceiptListItem,
  type ReceiptPrintHistoryDto,
  type ReceiptSnapshotDto,
} from './types.ts';

interface ReceiptsPanelProps {
  currentUser: AuthenticatedUser;
  money: (value: string | number) => string;
  initialPaymentId?: string | null;
  onClearInitialPayment?: () => void;
}

interface PrintPreviewMeta {
  printType: 'original' | 'reprint';
  copyNumber: number;
  printedAt: string;
  reprintReason: string | null;
  showDuplicateWatermark: boolean;
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString();
}

export function ReceiptsPanel({
  currentUser,
  money,
  initialPaymentId,
  onClearInitialPayment,
}: ReceiptsPanelProps) {
  const isFamily = currentUser.role === 'student' || currentUser.role === 'parent';
  const isFinanceStaff =
    !isFamily &&
    (currentUser.role === 'admin' ||
      currentUser.permissions.includes('finance.payments.record') ||
      currentUser.permissions.includes('finance.reports.read') ||
      currentUser.permissions.includes('finance.payments.refund'));

  const [items, setItems] = useState<ReceiptListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [receiptTypeFilter, setReceiptTypeFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  const [selectedReceipt, setSelectedReceipt] = useState<ReceiptDetailDto | null>(null);
  const [pairedReceipts, setPairedReceipts] = useState<ReceiptDetailDto[]>([]);
  const [printHistory, setPrintHistory] = useState<ReceiptPrintHistoryDto | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const [activePrintMeta, setActivePrintMeta] = useState<PrintPreviewMeta | null>(null);
  const [printingBusy, setPrintingBusy] = useState(false);

  const [reprintModalOpen, setReprintModalOpen] = useState(false);
  const [reprintReason, setReprintReason] = useState('');

  const loadReceipts = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      qs.set('page', String(page));
      qs.set('pageSize', '20');
      if (search.trim()) qs.set('search', search.trim());
      if (!isFamily && receiptTypeFilter) qs.set('receiptType', receiptTypeFilter);
      if (statusFilter) qs.set('status', statusFilter);

      const res = await apiRequest<{
        items: ReceiptListItem[];
        total: number;
        page: number;
        pageSize: number;
      }>(`/api/finance/receipts?${qs.toString()}`);
      setItems(res.items);
      setTotal(res.total);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load receipts.');
    } finally {
      setLoading(false);
    }
  }, [page, search, receiptTypeFilter, statusFilter, isFamily]);

  useEffect(() => {
    void loadReceipts();
  }, [loadReceipts]);

  const loadPrintHistory = useCallback(
    async (receiptId: string) => {
      if (!isFinanceStaff) {
        setPrintHistory(null);
        return;
      }
      try {
        const res = await apiRequest<ReceiptPrintHistoryDto>(
          `/api/finance/receipts/${receiptId}/print-logs`,
        );
        setPrintHistory(res);
      } catch {
        setPrintHistory(null);
      }
    },
    [isFinanceStaff],
  );

  const openPaymentReceipts = useCallback(
    async (paymentId: string, preferredType?: 'student_guardian' | 'institutional_office') => {
      setDetailLoading(true);
      setError(null);
      setNotice(null);
      setActivePrintMeta(null);
      try {
        const res = await apiRequest<{
          paymentId: string;
          legacyReceiptNumber: string;
          hasDualReceipts: boolean;
          receipts: ReceiptDetailDto[];
        }>(`/api/finance/payments/${paymentId}/receipts`);
        setPairedReceipts(res.receipts);
        const picked =
          (preferredType && res.receipts.find((r) => r.receiptType === preferredType)) ||
          res.receipts[0] ||
          null;
        setSelectedReceipt(picked);
        if (picked) {
          await loadPrintHistory(picked.id);
        } else {
          setPrintHistory(null);
        }
      } catch (err) {
        setError(err instanceof ApiClientError ? err.message : 'Unable to load receipt details.');
      } finally {
        setDetailLoading(false);
      }
    },
    [loadPrintHistory],
  );

  useEffect(() => {
    if (initialPaymentId) {
      void openPaymentReceipts(initialPaymentId, 'student_guardian');
      onClearInitialPayment?.();
    }
  }, [initialPaymentId, openPaymentReceipts, onClearInitialPayment]);

  async function selectReceiptRow(item: ReceiptListItem) {
    await openPaymentReceipts(item.paymentId, item.receiptType);
  }

  async function switchPairedCopy(receipt: ReceiptDetailDto) {
    setSelectedReceipt(receipt);
    setActivePrintMeta(null);
    await loadPrintHistory(receipt.id);
  }

  function triggerBrowserPrint() {
    window.setTimeout(() => {
      window.print();
    }, 120);
  }

  async function handlePrintOriginal() {
    if (!selectedReceipt || printingBusy) return;
    setPrintingBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        receiptId: string;
        showDuplicateWatermark: boolean;
        printLog: {
          printType: 'original' | 'reprint';
          copyNumber: number;
          printedAt: string;
          reprintReason: string | null;
        };
      }>(`/api/finance/receipts/${selectedReceipt.id}/print`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setActivePrintMeta({
        printType: res.printLog.printType,
        copyNumber: res.printLog.copyNumber,
        printedAt: res.printLog.printedAt,
        reprintReason: res.printLog.reprintReason,
        showDuplicateWatermark: res.showDuplicateWatermark,
      });
      setNotice(`Original copy #${res.printLog.copyNumber} logged for printing.`);
      await openPaymentReceipts(selectedReceipt.paymentId, selectedReceipt.receiptType);
      await loadReceipts();
      triggerBrowserPrint();
    } catch (err) {
      if (err instanceof ApiClientError && err.code === 'ORIGINAL_ALREADY_PRINTED') {
        setReprintModalOpen(true);
      } else {
        setError(err instanceof ApiClientError ? err.message : 'Unable to print receipt.');
      }
    } finally {
      setPrintingBusy(false);
    }
  }

  async function handleReprintSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedReceipt || printingBusy) return;
    const cleaned = reprintReason.trim();
    if (cleaned.length < 3) {
      setError('Please enter a reprint reason of at least 3 characters.');
      return;
    }
    setPrintingBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        receiptId: string;
        showDuplicateWatermark: boolean;
        printLog: {
          printType: 'original' | 'reprint';
          copyNumber: number;
          printedAt: string;
          reprintReason: string | null;
        };
      }>(`/api/finance/receipts/${selectedReceipt.id}/reprint`, {
        method: 'POST',
        body: JSON.stringify({ reason: cleaned }),
      });
      setReprintModalOpen(false);
      setReprintReason('');
      setActivePrintMeta({
        printType: res.printLog.printType,
        copyNumber: res.printLog.copyNumber,
        printedAt: res.printLog.printedAt,
        reprintReason: res.printLog.reprintReason,
        showDuplicateWatermark: true,
      });
      setNotice(
        `Reprint copy #${res.printLog.copyNumber} logged with DUPLICATE / REPRINT watermark.`,
      );
      await openPaymentReceipts(selectedReceipt.paymentId, selectedReceipt.receiptType);
      await loadReceipts();
      triggerBrowserPrint();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to log receipt reprint.');
    } finally {
      setPrintingBusy(false);
    }
  }

  const totalPages = Math.max(1, Math.ceil(total / 20));
  const showWatermark =
    Boolean(activePrintMeta?.showDuplicateWatermark) ||
    Boolean(selectedReceipt && selectedReceipt.printCount > 0 && !activePrintMeta);

  return (
    <div className="space-y-6">
      <div className="print:hidden space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              {isFamily ? 'Fee Receipts' : 'Dual Receipts & Print Management'}
            </h2>
            <p className="text-xs text-slate-600 mt-0.5">
              {isFamily
                ? 'Immutable Student / Guardian receipts generated for confirmed payments.'
                : 'Every newly confirmed payment generates distinct Student/Guardian (RCP-SG) and Institutional/Office (RCP-IO) immutable receipt snapshots.'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadReceipts()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap gap-3 items-end">
          <div className="flex-1 min-w-[200px]">
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Search receipts
            </label>
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="Receipt #, legacy #, student name or code"
                className="w-full pl-8 pr-3 py-1.5 text-sm border border-slate-300 rounded-md focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500"
              />
            </div>
          </div>

          {!isFamily && (
            <div className="w-48">
              <label className="block text-xs font-medium text-slate-700 mb-1">Copy type</label>
              <select
                value={receiptTypeFilter}
                onChange={(e) => {
                  setReceiptTypeFilter(e.target.value);
                  setPage(1);
                }}
                className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md bg-white"
              >
                <option value="">All copies</option>
                <option value="student_guardian">Student / Guardian</option>
                <option value="institutional_office">Institutional / Office</option>
              </select>
            </div>
          )}

          <div className="w-36">
            <label className="block text-xs font-medium text-slate-700 mb-1">Status</label>
            <select
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
              className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md bg-white"
            >
              <option value="">All statuses</option>
              <option value="active">Active</option>
              <option value="voided">Voided</option>
            </select>
          </div>
        </div>

        {error && (
          <div className="p-3 text-sm text-rose-800 bg-rose-50 border border-rose-200 rounded-md">
            {error}
          </div>
        )}
        {notice && (
          <div className="p-3 text-sm text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-md">
            {notice}
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Receipt List */}
        <section className="print:hidden xl:col-span-5 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
            <span className="text-sm font-semibold text-slate-900">Issued receipts</span>
            <span className="text-xs font-mono text-slate-500 tabular-nums">{total} total</span>
          </div>

          {loading ? (
            <p className="p-6 text-sm text-slate-500">Loading receipts...</p>
          ) : items.length === 0 ? (
            <div className="p-8 text-center">
              <FileText className="w-8 h-8 text-slate-300 mx-auto mb-2" />
              <p className="text-sm font-medium text-slate-700">No dual receipts found</p>
              <p className="text-xs text-slate-500 mt-1">
                Historical payments before Stage 6C Part 4 are not fabricated. Newly confirmed
                payments automatically appear here.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {items.map((item) => {
                const isSelected = selectedReceipt?.id === item.id;
                const isOffice = item.receiptType === 'institutional_office';
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => void selectReceiptRow(item)}
                    className={`w-full text-left px-4 py-3 transition-colors ${
                      isSelected ? 'bg-indigo-50/70' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-mono font-semibold text-slate-900">
                        {item.receiptNumber}
                      </span>
                      <span className="text-xs font-mono font-semibold text-slate-900 tabular-nums">
                        {money(item.amount)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 mt-1">
                      <span className="text-xs text-slate-700 truncate">
                        {item.studentName}{' '}
                        <span className="text-slate-400">({item.studentCode})</span>
                      </span>
                      <span
                        className={`text-[10px] font-medium uppercase tracking-wide px-1.5 py-0.5 rounded ${
                          isOffice
                            ? 'bg-slate-100 text-slate-700 border border-slate-300'
                            : 'bg-indigo-50 text-indigo-700 border border-indigo-200'
                        }`}
                      >
                        {isOffice ? 'Office' : 'Student'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 mt-1 text-[11px] text-slate-500">
                      <span>
                        {item.paymentDate} · {labelize(item.paymentMethod)}
                      </span>
                      <span>
                        {item.status === 'voided'
                          ? 'Voided'
                          : item.printCount === 0
                            ? 'Unprinted'
                            : `Printed ${item.printCount}×`}
                      </span>
                    </div>
                  </button>
                );
              })}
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
                  className="px-2 py-1 border border-slate-300 rounded disabled:opacity-40"
                >
                  Prev
                </button>
                <button
                  type="button"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="px-2 py-1 border border-slate-300 rounded disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </section>

        {/* Receipt Preview & Print Area */}
        <section className="xl:col-span-7 print:col-span-12 space-y-4">
          {detailLoading ? (
            <div className="bg-white border border-slate-200 rounded-lg p-8 text-sm text-slate-500">
              Loading immutable receipt snapshot...
            </div>
          ) : !selectedReceipt ? (
            <div className="print:hidden bg-white border border-dashed border-slate-300 rounded-lg p-10 text-center">
              <FileText className="w-9 h-9 text-slate-300 mx-auto mb-2" />
              <p className="text-sm font-medium text-slate-700">Select a receipt to inspect or print</p>
              <p className="text-xs text-slate-500 mt-1">
                Both paired copies can be viewed side by side by authorized finance staff.
              </p>
            </div>
          ) : (
            <>
              {/* Action bar (hidden when printing) */}
              <div className="print:hidden bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  {pairedReceipts.map((copy) => {
                    const isActive = copy.id === selectedReceipt.id;
                    const isOffice = copy.receiptType === 'institutional_office';
                    return (
                      <button
                        key={copy.id}
                        type="button"
                        onClick={() => void switchPairedCopy(copy)}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border ${
                          isActive
                            ? 'bg-indigo-600 text-white border-indigo-600'
                            : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                        }`}
                      >
                        {isOffice ? (
                          <ShieldCheck className="w-3.5 h-3.5" />
                        ) : (
                          <UserCheck className="w-3.5 h-3.5" />
                        )}
                        {isOffice ? 'Institutional / Office Copy' : 'Student / Guardian Copy'}
                      </button>
                    );
                  })}
                </div>

                <div className="flex items-center gap-2">
                  {selectedReceipt.printCount === 0 ? (
                    <button
                      type="button"
                      disabled={printingBusy}
                      onClick={() => void handlePrintOriginal()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-indigo-600 rounded-md hover:bg-indigo-700 disabled:opacity-50"
                    >
                      <Printer className="w-3.5 h-3.5" />
                      Print Original
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => triggerBrowserPrint()}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
                      >
                        <Printer className="w-3.5 h-3.5" />
                        Preview Print
                      </button>
                      {isFinanceStaff && (
                        <button
                          type="button"
                          disabled={printingBusy}
                          onClick={() => {
                            setError(null);
                            setReprintModalOpen(true);
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-indigo-600 rounded-md hover:bg-indigo-700 disabled:opacity-50"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          Reprint (with Reason)
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>

              {/* A4-Friendly Printable Receipt Document */}
              <ReceiptDocument
                receipt={selectedReceipt}
                money={money}
                showWatermark={showWatermark}
                printMeta={activePrintMeta}
              />

              {/* Print History Table (Staff Only, hidden on print) */}
              {isFinanceStaff && (
                <div className="print:hidden bg-white border border-slate-200 rounded-lg overflow-hidden">
                  <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-900">
                      <History className="w-4 h-4 text-slate-500" />
                      Print & Reprint History
                    </span>
                    <span className="text-xs font-mono text-slate-500 tabular-nums">
                      {printHistory?.printCount ?? 0} log(s)
                    </span>
                  </div>
                  {!printHistory || printHistory.logs.length === 0 ? (
                    <p className="p-4 text-xs text-slate-500">
                      This receipt copy has not been printed yet.
                    </p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs text-left">
                        <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                          <tr>
                            <th className="px-4 py-2 font-medium">Copy #</th>
                            <th className="px-4 py-2 font-medium">Type</th>
                            <th className="px-4 py-2 font-medium">Printed By</th>
                            <th className="px-4 py-2 font-medium">Printed At</th>
                            <th className="px-4 py-2 font-medium">Reason</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {printHistory.logs.map((log) => (
                            <tr key={log.id}>
                              <td className="px-4 py-2 font-mono tabular-nums text-slate-900">
                                #{log.copyNumber}
                              </td>
                              <td className="px-4 py-2">
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-medium uppercase ${
                                    log.printType === 'reprint'
                                      ? 'bg-amber-50 text-amber-800 border border-amber-200'
                                      : 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                                  }`}
                                >
                                  {log.printType}
                                </span>
                              </td>
                              <td className="px-4 py-2 text-slate-700">
                                {log.printedByName || 'Authorized Staff'}
                              </td>
                              <td className="px-4 py-2 text-slate-600 whitespace-nowrap">
                                {formatDateTime(log.printedAt)}
                              </td>
                              <td className="px-4 py-2 text-slate-600">
                                {log.reprintReason || '—'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </section>
      </div>

      {/* Reprint Reason Modal */}
      {reprintModalOpen && selectedReceipt && (
        <div className="print:hidden fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleReprintSubmit}
            className="bg-white border border-slate-200 rounded-lg shadow-xl max-w-md w-full p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">Log Receipt Reprint</h3>
              <button
                type="button"
                onClick={() => setReprintModalOpen(false)}
                className="text-slate-400 hover:text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-600">
              Reprinting <span className="font-mono font-semibold">{selectedReceipt.receiptNumber}</span>{' '}
              creates copy #{selectedReceipt.printCount + 1} in the immutable print log and marks
              the printout with a visible <strong>DUPLICATE / REPRINT</strong> watermark.
            </p>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Mandatory reprint reason *
              </label>
              <textarea
                required
                minLength={3}
                maxLength={400}
                rows={3}
                value={reprintReason}
                onChange={(e) => setReprintReason(e.target.value)}
                placeholder="e.g., Guardian misplaced original copy"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setReprintModalOpen(false)}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={printingBusy || reprintReason.trim().length < 3}
                className="px-3 py-1.5 text-xs font-medium text-white bg-indigo-600 rounded-md hover:bg-indigo-700 disabled:opacity-50"
              >
                {printingBusy ? 'Logging...' : 'Confirm & Print Duplicate'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

function ReceiptDocument({
  receipt,
  money,
  showWatermark,
  printMeta,
}: {
  receipt: ReceiptDetailDto;
  money: (value: string | number) => string;
  showWatermark: boolean;
  printMeta: PrintPreviewMeta | null;
}) {
  const s: ReceiptSnapshotDto = receipt.snapshot;
  const isOffice = receipt.receiptType === 'institutional_office';

  return (
    <article
      className={`receipt-print-sheet relative overflow-hidden bg-white border rounded-lg p-6 md:p-8 print:border-0 print:rounded-none print:p-4 text-slate-900 ${
        isOffice ? 'border-slate-400' : 'border-slate-200'
      }`}
    >
      {/* Visible Duplicate / Reprint Watermark */}
      {showWatermark && (
        <div
          aria-hidden="true"
          className="pointer-events-none select-none absolute inset-0 flex items-center justify-center z-0 overflow-hidden"
        >
          <span className="text-4xl md:text-5xl font-black tracking-widest uppercase text-rose-600/15 -rotate-30 border-4 border-rose-600/15 px-6 py-2 rounded">
            DUPLICATE / REPRINT
          </span>
        </div>
      )}

      <div className="relative z-10 space-y-5">
        {receipt.status === 'voided' && (
          <div className="p-2.5 text-xs font-medium text-rose-900 bg-rose-50 border border-rose-200 rounded">
            VOIDED RECEIPT{receipt.voidReason ? ` — Reason: ${receipt.voidReason}` : ''}
          </div>
        )}

        {/* School Header */}
        <header className="border-b-2 border-slate-900 pb-4 flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            {s.school.logoUrl && (
              <img
                src={s.school.logoUrl}
                alt={s.school.schoolName}
                className="w-12 h-12 object-contain rounded border border-slate-200 bg-white"
              />
            )}
            <div>
              <h3 className="text-lg font-bold tracking-tight text-slate-900">
                {s.school.schoolName}
              </h3>
              {s.school.tagline && (
                <p className="text-xs text-slate-600">{s.school.tagline}</p>
              )}
              <p className="text-[11px] text-slate-500 mt-1 space-x-2">
                {s.school.address && <span>{s.school.address}</span>}
                {s.school.phone && <span>· {s.school.phone}</span>}
                {s.school.email && <span>· {s.school.email}</span>}
              </p>
            </div>
          </div>

          <div className="text-right">
            <span
              className={`inline-block text-[11px] font-bold uppercase tracking-wider px-2.5 py-1 rounded border ${
                isOffice
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-indigo-50 text-indigo-700 border-indigo-300'
              }`}
            >
              {s.copyLabel}
            </span>
            {showWatermark && (
              <div className="mt-1">
                <span className="inline-block text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-300">
                  Duplicate / Reprint
                  {printMeta?.copyNumber ? ` · Copy #${printMeta.copyNumber}` : ''}
                </span>
              </div>
            )}
            <p className="font-mono text-sm font-bold text-slate-900 mt-1.5">{receipt.receiptNumber}</p>
            <p className="text-[11px] text-slate-500">Issued: {formatDateTime(s.issuedAt)}</p>
          </div>
        </header>

        {/* Student & Payment Metadata Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
          <div className="bg-slate-50 border border-slate-200 rounded p-3 space-y-1.5">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              Student & Academic Details
            </p>
            <p className="text-sm font-semibold text-slate-900">{s.student.fullName}</p>
            <p className="text-slate-700">
              Code: <span className="font-mono font-medium">{s.student.studentCode}</span>
              {s.student.rollNumber ? ` · Roll: ${s.student.rollNumber}` : ''}
            </p>
            <p className="text-slate-700">
              Class: {s.student.className || '—'}
              {s.student.sectionName ? ` (${s.student.sectionName})` : ''}
            </p>
            <p className="text-slate-600">Academic Year: {s.student.academicYear || '—'}</p>
            {(s.payer.name || s.payer.relation) && (
              <p className="text-slate-600 pt-1 border-t border-slate-200">
                Payer: {s.payer.name || '—'}
                {s.payer.relation ? ` (${s.payer.relation})` : ''}
              </p>
            )}
          </div>

          <div className="bg-slate-50 border border-slate-200 rounded p-3 space-y-1.5">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              Payment Details
            </p>
            <div className="flex justify-between gap-2">
              <span className="text-slate-600">Payment Date</span>
              <span className="font-medium font-mono">{s.payment.paymentDate}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-slate-600">Method</span>
              <span className="font-medium">{labelize(s.payment.method)}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-slate-600">Account</span>
              <span className="font-medium text-right">
                {s.financialAccount.name} ({s.financialAccount.code})
                {s.financialAccount.accountNumberMasked
                  ? ` · ${s.financialAccount.accountNumberMasked}`
                  : ''}
              </span>
            </div>
            {s.financialAccount.providerName && (
              <div className="flex justify-between gap-2">
                <span className="text-slate-600">Provider</span>
                <span className="font-medium">{s.financialAccount.providerName}</span>
              </div>
            )}
            {s.payment.referenceNumber && (
              <div className="flex justify-between gap-2">
                <span className="text-slate-600">Reference</span>
                <span className="font-mono font-medium">{s.payment.referenceNumber}</span>
              </div>
            )}
            <div className="flex justify-between gap-2 pt-1 border-t border-slate-200">
              <span className="text-slate-600">Legacy Ref #</span>
              <span className="font-mono text-slate-700">{s.payment.legacyReceiptNumber}</span>
            </div>
          </div>
        </div>

        {/* Category-wise Allocation Breakdown */}
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-600 mb-2">
            Invoice & Category Allocation Breakdown
          </p>
          {s.allocations.length === 0 ? (
            <div className="border border-slate-200 rounded p-3 text-xs text-slate-600 bg-slate-50">
              No invoice allocations were applied at issuance. Amount recorded as unallocated
              receipt / wallet credit as summarized below.
            </div>
          ) : (
            <div className="border border-slate-200 rounded overflow-hidden">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                  <tr>
                    <th className="px-3 py-2 font-medium">Invoice / Period</th>
                    <th className="px-3 py-2 font-medium">Category & Line Item</th>
                    <th className="px-3 py-2 font-medium text-right">Allocated</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {s.allocations.map((inv) =>
                    inv.items.map((item, idx) => (
                      <tr key={`${inv.invoiceId}-${item.invoiceItemId}`}>
                        <td className="px-3 py-2 align-top">
                          {idx === 0 ? (
                            <>
                              <p className="font-mono font-medium text-slate-900">
                                {inv.invoiceNumber}
                              </p>
                              <p className="text-[11px] text-slate-500">{inv.billingPeriod}</p>
                              <p className="text-[10px] text-slate-400">
                                Balance after: {money(inv.remainingBalanceAfter)}
                              </p>
                            </>
                          ) : null}
                        </td>
                        <td className="px-3 py-2 align-top">
                          <span className="font-medium text-slate-800">{item.categoryName}</span>
                          <p className="text-[11px] text-slate-500">{item.description}</p>
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums font-medium text-slate-900 align-top">
                          {money(item.allocatedAmount)}
                        </td>
                      </tr>
                    )),
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Totals Summary */}
        <div className="flex justify-end">
          <div className="w-full sm:w-72 border border-slate-200 rounded bg-slate-50 p-3 space-y-1.5 text-xs">
            <div className="flex justify-between">
              <span className="text-slate-600">Total Paid</span>
              <span className="font-mono font-bold tabular-nums text-slate-900">
                {money(s.totals.paymentAmount)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-600">Allocated to Invoices</span>
              <span className="font-mono tabular-nums text-slate-800">
                {money(s.totals.totalAllocated)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-600">Credited to Wallet</span>
              <span className="font-mono tabular-nums text-slate-800">
                {money(s.totals.walletCreditAdded)}
              </span>
            </div>
            <div className="flex justify-between pt-1 border-t border-slate-300">
              <span className="text-slate-700 font-medium">Unallocated Remainder</span>
              <span className="font-mono font-semibold tabular-nums text-indigo-700">
                {money(s.totals.unallocatedBalance)}
              </span>
            </div>
          </div>
        </div>

        {s.payment.notes && (
          <p className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded p-2.5">
            <span className="font-semibold text-slate-700">Notes:</span> {s.payment.notes}
          </p>
        )}

        {/* Institutional-Only Accounting & Filing Reference */}
        {isOffice && s.institutional && (
          <div className="border border-slate-300 bg-slate-100/70 rounded p-3 space-y-1.5 text-[11px]">
            <p className="font-bold uppercase tracking-wider text-slate-800">
              Internal Accounting & Office Filing Reference
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1">
              <p>
                <span className="text-slate-500">Collected By:</span>{' '}
                <span className="font-medium text-slate-900">{s.institutional.collectorName}</span>
              </p>
              <p>
                <span className="text-slate-500">Paired Student Receipt:</span>{' '}
                <span className="font-mono font-medium text-slate-900">
                  {s.pairedStudentReceiptNumber || '—'}
                </span>
              </p>
              <p>
                <span className="text-slate-500">Payment Journal Ref:</span>{' '}
                <span className="font-mono text-slate-800">
                  {s.institutional.journalEntryNumber || '—'}
                </span>
              </p>
              <p>
                <span className="text-slate-500">Allocation Journal Ref:</span>{' '}
                <span className="font-mono text-slate-800">
                  {s.institutional.allocationJournalEntryNumber || '—'}
                </span>
              </p>
              <p>
                <span className="text-slate-500">Wallet Journal Ref:</span>{' '}
                <span className="font-mono text-slate-800">
                  {s.institutional.walletJournalEntryNumber || '—'}
                </span>
              </p>
              <p>
                <span className="text-slate-500">Payment ID:</span>{' '}
                <span className="font-mono text-slate-700">{s.institutional.paymentId}</span>
              </p>
            </div>
            <p className="text-slate-500 italic pt-1">{s.institutional.internalFilingNote}</p>
          </div>
        )}

        {/* Signature Block (Student Copy) */}
        {!isOffice && (
          <div className="pt-8 grid grid-cols-2 gap-8 text-xs text-slate-600">
            <div className="border-t border-slate-400 pt-1.5 text-center">
              {s.signatureBlock?.payerLabel ?? 'Payer Signature'}
            </div>
            <div className="border-t border-slate-400 pt-1.5 text-center">
              {s.signatureBlock?.authorizedLabel ?? 'Authorized Signature'}
            </div>
          </div>
        )}

        <footer className="pt-3 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-500">
          <span>
            {s.school.reportFooterText ||
              'Computer-generated immutable receipt snapshot. Preserve for official records.'}
          </span>
          <span className="font-mono">
            {printMeta
              ? `Printed ${printMeta.printType.toUpperCase()} #${printMeta.copyNumber}`
              : `Print count: ${receipt.printCount}`}
          </span>
        </footer>
      </div>
    </article>
  );
}
