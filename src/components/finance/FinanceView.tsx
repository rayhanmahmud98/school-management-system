import { useCallback, useEffect, useState } from 'react';
import { Printer, Receipt, RotateCcw } from 'lucide-react';
import type { AcademicYearRecord, ClassRecord } from '../../../shared/schemas/academics.ts';
import type { AuthenticatedUser } from '../../../shared/schemas/auth.ts';
import {
  FEE_FREQUENCIES,
  INVOICE_STATUSES,
  PAYMENT_METHODS,
  WAIVER_TYPES,
  type FeeFrequency,
  type PaymentMethod,
  type WaiverType,
} from '../../../shared/schemas/finance.ts';
import { ApiClientError, apiRequest } from '../../lib/api.ts';
import { can } from '../../lib/permissions.ts';

type FinanceTab = 'invoices' | 'structures' | 'reports';

interface FinanceViewProps {
  currentUser: AuthenticatedUser;
}

interface FeeCategoryItem {
  id: string;
  name: string;
  code: string;
  frequency: string;
  description: string | null;
}

interface FeeStructureItem {
  id: string;
  academicYearId: string;
  academicYearName: string;
  classId: string;
  className: string;
  categoryId: string;
  categoryName: string;
  frequency: string;
  amount: number;
  dueDay: number;
  description: string | null;
}

interface InvoiceListItem {
  id: string;
  invoiceNumber: string;
  studentId: string;
  studentName: string;
  studentCode: string;
  className: string;
  academicYearName: string;
  billingPeriod: string;
  issueDate: string;
  dueDate: string;
  subtotalAmount: number;
  discountAmount: number;
  netAmount: number;
  paidAmount: number;
  balanceAmount: number;
  status: string;
}

interface InvoiceDetail extends InvoiceListItem {
  notes: string | null;
  items: Array<{ id: string; description: string; amount: number }>;
  waivers: Array<{
    id: string;
    waiverType: string;
    amount: number;
    reason: string;
    approvedByName: string | null;
    createdAt: string;
  }>;
  payments: Array<{
    id: string;
    receiptNumber: string;
    amount: number;
    paymentMethod: string;
    referenceNumber: string | null;
    paymentDate: string;
    status: string;
    reversalReason: string | null;
    receivedByName: string | null;
  }>;
}

interface FinanceReport {
  summary: {
    totalInvoices: number;
    totalBilled: number;
    totalWaivers: number;
    totalNet: number;
    totalCollected: number;
    totalOutstanding: number;
    overdueCount: number;
  };
  byMethod: Array<{ paymentMethod: string; totalAmount: number; paymentCount: number }>;
  recentLedger: Array<{
    id: string;
    entryDate: string;
    studentName: string;
    entryType: string;
    debitAmount: number;
    creditAmount: number;
    description: string;
    recordedByName: string | null;
    createdAt: string;
  }>;
}

function money(val: number): string {
  return val.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function labelize(v: string): string {
  return v.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export function FinanceView({ currentUser }: FinanceViewProps) {
  const today = new Date().toISOString().slice(0, 10);
  const isStudentOrParent = currentUser.role === 'student' || currentUser.role === 'parent';

  const [tab, setTab] = useState<FinanceTab>('invoices');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [years, setYears] = useState<AcademicYearRecord[]>([]);
  const [classes, setClasses] = useState<ClassRecord[]>([]);
  const [categories, setCategories] = useState<FeeCategoryItem[]>([]);
  const [structures, setStructures] = useState<FeeStructureItem[]>([]);
  const [invoices, setInvoices] = useState<InvoiceListItem[]>([]);
  const [invoiceTotal, setInvoiceTotal] = useState(0);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [selectedInvoice, setSelectedInvoice] = useState<InvoiceDetail | null>(null);
  const [report, setReport] = useState<FinanceReport | null>(null);

  // Category form
  const [catName, setCatName] = useState('');
  const [catCode, setCatCode] = useState('');
  const [catFreq, setCatFreq] = useState<FeeFrequency>('monthly');
  const [catDesc, setCatDesc] = useState('');

  // Structure form
  const [strYearId, setStrYearId] = useState('');
  const [strClassId, setStrClassId] = useState('');
  const [strCatId, setStrCatId] = useState('');
  const [strAmount, setStrAmount] = useState('');
  const [strDueDay, setStrDueDay] = useState(10);

  // Bulk invoice form
  const [bulkYearId, setBulkYearId] = useState('');
  const [bulkClassId, setBulkClassId] = useState('');
  const [bulkPeriod, setBulkPeriod] = useState('');
  const [bulkIssue, setBulkIssue] = useState(today);
  const [bulkDue, setBulkDue] = useState(today);

  // Payment form inside invoice detail
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState<PaymentMethod>('cash');
  const [payDate, setPayDate] = useState(today);
  const [payRef, setPayRef] = useState('');

  // Waiver form inside invoice detail
  const [waiverType, setWaiverType] = useState<WaiverType>('discount');
  const [waiverAmount, setWaiverAmount] = useState('');
  const [waiverReason, setWaiverReason] = useState('');

  // Reversal modal
  const [reversingPaymentId, setReversingPaymentId] = useState<string | null>(null);
  const [reversalReason, setReversalReason] = useState('');

  const canManageStructures = can(currentUser, 'finance.structures.manage');
  const canManageInvoices = can(currentUser, 'finance.invoices.manage');
  const canRecordPayments = can(currentUser, 'finance.payments.record');
  const canManageWaivers = can(currentUser, 'finance.waivers.manage');
  const canReverse = can(currentUser, 'finance.payments.refund');
  const canReadReports = can(currentUser, 'finance.reports.read');

  const loadInvoices = useCallback(async () => {
    try {
      const qs = new URLSearchParams();
      if (search.trim()) qs.set('search', search.trim());
      if (statusFilter) qs.set('status', statusFilter);
      const res = await apiRequest<{ total: number; items: InvoiceListItem[] }>(
        `/api/finance/invoices?${qs.toString()}`,
      );
      setInvoices(res.items);
      setInvoiceTotal(res.total);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load invoices.');
    }
  }, [search, statusFilter]);

  const loadStructuresAndRefs = useCallback(async () => {
    try {
      const [catRes, strRes] = await Promise.all([
        apiRequest<{ items: FeeCategoryItem[] }>('/api/finance/categories'),
        apiRequest<{ items: FeeStructureItem[] }>('/api/finance/structures'),
      ]);
      setCategories(catRes.items);
      setStructures(strRes.items);

      if (can(currentUser, 'academics.read')) {
        const [yRes, cRes] = await Promise.all([
          apiRequest<{ items: AcademicYearRecord[] }>('/api/academics/years'),
          apiRequest<{ items: ClassRecord[] }>('/api/academics/classes'),
        ]);
        setYears(yRes.items);
        setClasses(cRes.items);
        const activeYear = yRes.items.find((y) => y.isActive) ?? yRes.items[0];
        if (!strYearId && activeYear) setStrYearId(activeYear.id);
        if (!bulkYearId && activeYear) setBulkYearId(activeYear.id);
      }
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load fee structures.');
    }
  }, [currentUser, strYearId, bulkYearId]);

  const loadReport = useCallback(async () => {
    if (!canReadReports) return;
    try {
      const res = await apiRequest<FinanceReport>('/api/finance/reports/summary');
      setReport(res);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load finance report.');
    }
  }, [canReadReports]);

  useEffect(() => {
    if (tab === 'invoices') void loadInvoices();
    if (tab === 'structures' && !isStudentOrParent) void loadStructuresAndRefs();
    if (tab === 'reports' && canReadReports) void loadReport();
  }, [tab, isStudentOrParent, canReadReports, loadInvoices, loadStructuresAndRefs, loadReport]);

  useEffect(() => {
    if (!isStudentOrParent && canManageInvoices) void loadStructuresAndRefs();
  }, [isStudentOrParent, canManageInvoices, loadStructuresAndRefs]);

  async function openInvoice(id: string) {
    setError(null);
    try {
      const res = await apiRequest<{ invoice: InvoiceDetail }>(`/api/finance/invoices/${id}`);
      setSelectedInvoice(res.invoice);
      setPayAmount(res.invoice.balanceAmount > 0 ? String(res.invoice.balanceAmount) : '');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load invoice details.');
    }
  }

  async function handleCreateCategory(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/api/finance/categories', {
        method: 'POST',
        body: JSON.stringify({
          name: catName,
          code: catCode,
          frequency: catFreq,
          description: catDesc || null,
        }),
      });
      setNotice('Fee category created.');
      setCatName('');
      setCatCode('');
      setCatDesc('');
      await loadStructuresAndRefs();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to create category.');
    }
  }

  async function handleCreateStructure(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/api/finance/structures', {
        method: 'POST',
        body: JSON.stringify({
          academicYearId: strYearId,
          classId: strClassId,
          categoryId: strCatId,
          amount: Number(strAmount),
          dueDay: strDueDay,
        }),
      });
      setNotice('Fee structure created.');
      setStrAmount('');
      await loadStructuresAndRefs();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to create fee structure.');
    }
  }

  async function handleBulkGenerate(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ createdCount: number; skippedCount: number }>(
        '/api/finance/invoices/bulk',
        {
          method: 'POST',
          body: JSON.stringify({
            academicYearId: bulkYearId,
            classId: bulkClassId,
            billingPeriod: bulkPeriod,
            issueDate: bulkIssue,
            dueDate: bulkDue,
          }),
        },
      );
      setNotice(
        `Generated ${res.createdCount} invoice(s). Skipped ${res.skippedCount} duplicate(s).`,
      );
      setBulkPeriod('');
      await loadInvoices();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to generate invoices.');
    }
  }

  async function handleRecordPayment(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedInvoice) return;
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ receiptNumber: string }>('/api/finance/payments', {
        method: 'POST',
        body: JSON.stringify({
          invoiceId: selectedInvoice.id,
          amount: Number(payAmount),
          paymentMethod: payMethod,
          referenceNumber: payRef || null,
          paymentDate: payDate,
        }),
      });
      setNotice(`Payment recorded. Receipt issued: ${res.receiptNumber}`);
      setPayRef('');
      await openInvoice(selectedInvoice.id);
      await loadInvoices();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to record payment.');
    }
  }

  async function handleApplyWaiver(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedInvoice) return;
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/finance/invoices/${selectedInvoice.id}/waivers`, {
        method: 'POST',
        body: JSON.stringify({
          waiverType,
          amount: Number(waiverAmount),
          reason: waiverReason,
        }),
      });
      setNotice('Waiver applied and logged.');
      setWaiverAmount('');
      setWaiverReason('');
      await openInvoice(selectedInvoice.id);
      await loadInvoices();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to apply waiver.');
    }
  }

  async function handleReversePayment(e: React.FormEvent) {
    e.preventDefault();
    if (!reversingPaymentId || !selectedInvoice) return;
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/finance/payments/${reversingPaymentId}/reverse`, {
        method: 'POST',
        body: JSON.stringify({ reason: reversalReason }),
      });
      setNotice('Payment reversed and invoice balance restored.');
      setReversingPaymentId(null);
      setReversalReason('');
      await openInvoice(selectedInvoice.id);
      await loadInvoices();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to reverse payment.');
    }
  }

  return (
    <div className="space-y-6">
      <div className="print:hidden space-y-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Fees & finance</h1>
          <p className="text-sm text-slate-600 mt-0.5">
            Fee structures, student invoicing, sequential receipts, audited waivers, and immutable ledger.
          </p>
        </div>

        <div className="border-b border-slate-200 flex overflow-x-auto gap-6">
          <button
            type="button"
            onClick={() => setTab('invoices')}
            className={`pb-3 text-sm font-medium border-b-2 whitespace-nowrap ${
              tab === 'invoices'
                ? 'border-blue-700 text-blue-700'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            {isStudentOrParent ? 'My fee invoices' : 'Invoices & payments'}
          </button>
          {!isStudentOrParent && (
            <button
              type="button"
              onClick={() => setTab('structures')}
              className={`pb-3 text-sm font-medium border-b-2 whitespace-nowrap ${
                tab === 'structures'
                  ? 'border-blue-700 text-blue-700'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              Categories & structures
            </button>
          )}
          {canReadReports && (
            <button
              type="button"
              onClick={() => setTab('reports')}
              className={`pb-3 text-sm font-medium border-b-2 whitespace-nowrap ${
                tab === 'reports'
                  ? 'border-blue-700 text-blue-700'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              Reports & ledger
            </button>
          )}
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

      {tab === 'invoices' && (
        <div className="space-y-6">
          {canManageInvoices && (
            <form
              onSubmit={(e) => void handleBulkGenerate(e)}
              className="print:hidden bg-white border border-slate-200 rounded-lg p-5 space-y-3"
            >
              <h2 className="text-sm font-semibold text-slate-900">Generate bulk class invoices</h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2 items-end">
                <select
                  required
                  value={bulkYearId}
                  onChange={(e) => setBulkYearId(e.target.value)}
                  className="px-2.5 py-2 text-xs border border-slate-300 rounded-md bg-white"
                >
                  <option value="">Academic year</option>
                  {years.map((y) => (
                    <option key={y.id} value={y.id}>
                      {y.name}
                    </option>
                  ))}
                </select>
                <select
                  required
                  value={bulkClassId}
                  onChange={(e) => setBulkClassId(e.target.value)}
                  className="px-2.5 py-2 text-xs border border-slate-300 rounded-md bg-white"
                >
                  <option value="">Class</option>
                  {classes.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
                <input
                  required
                  value={bulkPeriod}
                  onChange={(e) => setBulkPeriod(e.target.value)}
                  placeholder="Period (e.g. Jan 2026)"
                  className="px-2.5 py-2 text-xs border border-slate-300 rounded-md"
                />
                <input
                  type="date"
                  required
                  value={bulkIssue}
                  onChange={(e) => setBulkIssue(e.target.value)}
                  aria-label="Issue date"
                  className="px-2.5 py-2 text-xs border border-slate-300 rounded-md"
                />
                <input
                  type="date"
                  required
                  value={bulkDue}
                  onChange={(e) => setBulkDue(e.target.value)}
                  aria-label="Due date"
                  className="px-2.5 py-2 text-xs border border-slate-300 rounded-md"
                />
                <button
                  type="submit"
                  className="px-3 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md"
                >
                  Generate invoices
                </button>
              </div>
            </form>
          )}

          <div className="print:hidden flex flex-wrap items-center gap-3">
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search invoice # or student..."
              className="px-3 py-2 text-sm border border-slate-300 rounded-md bg-white w-72"
            />
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
            >
              <option value="">All statuses</option>
              {INVOICE_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {labelize(st)}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => void loadInvoices()}
              className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md"
            >
              Apply filter
            </button>
            <span className="text-xs font-mono text-slate-500 ml-auto tabular-nums">
              {invoiceTotal} invoice(s)
            </span>
          </div>

          <section className="print:hidden bg-white border border-slate-200 rounded-lg overflow-hidden">
            {invoices.length === 0 ? (
              <p className="p-6 text-sm text-slate-500">No invoices found matching the current filter.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500">
                    <tr>
                      <th className="px-5 py-3">Invoice</th>
                      <th className="px-5 py-3">Student</th>
                      <th className="px-5 py-3">Period / Due</th>
                      <th className="px-5 py-3 text-right">Net</th>
                      <th className="px-5 py-3 text-right">Paid</th>
                      <th className="px-5 py-3 text-right">Balance</th>
                      <th className="px-5 py-3">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {invoices.map((inv) => (
                      <tr key={inv.id} className="hover:bg-slate-50">
                        <td className="px-5 py-3">
                          <button
                            type="button"
                            onClick={() => void openInvoice(inv.id)}
                            className="font-mono text-xs font-medium text-blue-700 hover:underline"
                          >
                            {inv.invoiceNumber}
                          </button>
                        </td>
                        <td className="px-5 py-3">
                          <p className="font-medium text-slate-900">{inv.studentName}</p>
                          <p className="text-xs text-slate-500">
                            {inv.studentCode} · {inv.className}
                          </p>
                        </td>
                        <td className="px-5 py-3 text-xs text-slate-600">
                          {inv.billingPeriod}
                          <span className="block font-mono tabular-nums text-slate-400">
                            Due {inv.dueDate}
                          </span>
                        </td>
                        <td className="px-5 py-3 text-right font-mono text-xs tabular-nums">
                          {money(inv.netAmount)}
                        </td>
                        <td className="px-5 py-3 text-right font-mono text-xs tabular-nums">
                          {money(inv.paidAmount)}
                        </td>
                        <td className="px-5 py-3 text-right font-mono text-xs font-semibold tabular-nums">
                          {money(inv.balanceAmount)}
                        </td>
                        <td className="px-5 py-3 text-xs text-slate-700">{labelize(inv.status)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {selectedInvoice && (
            <article className="bg-white border border-slate-200 print:border-slate-400 rounded-lg p-6 space-y-5">
              <header className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-4">
                <div>
                  <p className="text-xs font-medium text-slate-500 uppercase tracking-wide flex items-center gap-1.5">
                    <Receipt className="h-3.5 w-3.5" aria-hidden="true" />
                    Fee Invoice · {selectedInvoice.invoiceNumber}
                  </p>
                  <h3 className="text-lg font-semibold text-slate-900 mt-0.5">
                    {selectedInvoice.studentName} ({selectedInvoice.studentCode})
                  </h3>
                  <p className="text-xs text-slate-600">
                    {selectedInvoice.className} · {selectedInvoice.academicYearName} · {selectedInvoice.billingPeriod} · Due{' '}
                    {selectedInvoice.dueDate}
                  </p>
                </div>
                <div className="print:hidden flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 rounded-md"
                  >
                    <Printer className="h-3.5 w-3.5" aria-hidden="true" />
                    Print invoice / receipts
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedInvoice(null)}
                    className="px-3 py-1.5 text-xs text-slate-600 hover:text-slate-900"
                  >
                    Close
                  </button>
                </div>
              </header>

              <table className="w-full text-xs text-left border border-slate-200">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="px-4 py-2">Fee item</th>
                    <th className="px-4 py-2 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {selectedInvoice.items.map((item) => (
                    <tr key={item.id}>
                      <td className="px-4 py-2">{item.description}</td>
                      <td className="px-4 py-2 text-right font-mono tabular-nums">{money(item.amount)}</td>
                    </tr>
                  ))}
                  <tr className="bg-slate-50 font-medium">
                    <td className="px-4 py-2">Subtotal / Waivers / Net</td>
                    <td className="px-4 py-2 text-right font-mono tabular-nums">
                      {money(selectedInvoice.subtotalAmount)} − {money(selectedInvoice.discountAmount)} ={' '}
                      {money(selectedInvoice.netAmount)}
                    </td>
                  </tr>
                  <tr className="font-semibold">
                    <td className="px-4 py-2">Paid / Remaining Balance</td>
                    <td className="px-4 py-2 text-right font-mono tabular-nums">
                      {money(selectedInvoice.paidAmount)} / {money(selectedInvoice.balanceAmount)}
                    </td>
                  </tr>
                </tbody>
              </table>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="space-y-3">
                  <h4 className="text-xs font-semibold text-slate-900">Payment receipts</h4>
                  {selectedInvoice.payments.length === 0 ? (
                    <p className="text-xs text-slate-500">No payments recorded yet.</p>
                  ) : (
                    <ul className="divide-y divide-slate-200 border border-slate-200 rounded-md text-xs">
                      {selectedInvoice.payments.map((p) => (
                        <li key={p.id} className="p-3 flex items-start justify-between gap-2">
                          <div>
                            <p className="font-mono font-medium text-slate-900">
                              {p.receiptNumber} · {money(p.amount)} ({labelize(p.paymentMethod)})
                            </p>
                            <p className="text-slate-500">
                              {p.paymentDate} · {labelize(p.status)}
                              {p.referenceNumber ? ` · Ref ${p.referenceNumber}` : ''}
                            </p>
                            {p.reversalReason && (
                              <p className="text-rose-700 mt-0.5">Reversed: {p.reversalReason}</p>
                            )}
                          </div>
                          {canReverse && p.status === 'completed' && (
                            <button
                              type="button"
                              onClick={() => setReversingPaymentId(p.id)}
                              className="print:hidden inline-flex items-center gap-1 text-rose-700 hover:underline shrink-0"
                            >
                              <RotateCcw className="h-3 w-3" aria-hidden="true" />
                              Reverse
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}

                  {canRecordPayments && selectedInvoice.balanceAmount > 0 && selectedInvoice.status !== 'cancelled' && (
                    <form
                      onSubmit={(e) => void handleRecordPayment(e)}
                      className="print:hidden pt-3 border-t border-slate-200 space-y-2"
                    >
                      <p className="text-xs font-medium text-slate-700">Record payment</p>
                      <div className="grid grid-cols-2 gap-2">
                        <input
                          type="number"
                          step="0.01"
                          min="0.01"
                          max={selectedInvoice.balanceAmount}
                          required
                          value={payAmount}
                          onChange={(e) => setPayAmount(e.target.value)}
                          placeholder="Amount"
                          className="px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-md"
                        />
                        <select
                          value={payMethod}
                          onChange={(e) => setPayMethod(e.target.value as PaymentMethod)}
                          className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                        >
                          {PAYMENT_METHODS.map((m) => (
                            <option key={m} value={m}>
                              {labelize(m)}
                            </option>
                          ))}
                        </select>
                        <input
                          type="date"
                          required
                          value={payDate}
                          onChange={(e) => setPayDate(e.target.value)}
                          className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md"
                        />
                        <input
                          value={payRef}
                          onChange={(e) => setPayRef(e.target.value)}
                          placeholder="Reference # (optional)"
                          className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md"
                        />
                      </div>
                      <button
                        type="submit"
                        className="px-3 py-1.5 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md"
                      >
                        Record payment & issue receipt
                      </button>
                    </form>
                  )}
                </div>

                <div className="space-y-3">
                  <h4 className="text-xs font-semibold text-slate-900">Waivers & discounts</h4>
                  {selectedInvoice.waivers.length === 0 ? (
                    <p className="text-xs text-slate-500">No waivers applied.</p>
                  ) : (
                    <ul className="divide-y divide-slate-200 border border-slate-200 rounded-md text-xs">
                      {selectedInvoice.waivers.map((w) => (
                        <li key={w.id} className="p-3">
                          <p className="font-medium text-slate-900">
                            {labelize(w.waiverType)} · <span className="font-mono">{money(w.amount)}</span>
                          </p>
                          <p className="text-slate-600">{w.reason}</p>
                        </li>
                      ))}
                    </ul>
                  )}

                  {canManageWaivers && selectedInvoice.balanceAmount > 0 && selectedInvoice.status !== 'cancelled' && (
                    <form
                      onSubmit={(e) => void handleApplyWaiver(e)}
                      className="print:hidden pt-3 border-t border-slate-200 space-y-2"
                    >
                      <p className="text-xs font-medium text-slate-700">Apply audited waiver</p>
                      <div className="grid grid-cols-2 gap-2">
                        <select
                          value={waiverType}
                          onChange={(e) => setWaiverType(e.target.value as WaiverType)}
                          className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                        >
                          {WAIVER_TYPES.map((w) => (
                            <option key={w} value={w}>
                              {labelize(w)}
                            </option>
                          ))}
                        </select>
                        <input
                          type="number"
                          step="0.01"
                          min="0.01"
                          max={selectedInvoice.balanceAmount}
                          required
                          value={waiverAmount}
                          onChange={(e) => setWaiverAmount(e.target.value)}
                          placeholder="Amount"
                          className="px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-md"
                        />
                      </div>
                      <input
                        required
                        minLength={3}
                        value={waiverReason}
                        onChange={(e) => setWaiverReason(e.target.value)}
                        placeholder="Reason for scholarship / waiver"
                        className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md"
                      />
                      <button
                        type="submit"
                        className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
                      >
                        Apply waiver
                      </button>
                    </form>
                  )}
                </div>
              </div>
            </article>
          )}
        </div>
      )}

      {tab === 'structures' && !isStudentOrParent && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
            <h2 className="text-sm font-semibold text-slate-900">Fee categories</h2>
            <ul className="divide-y divide-slate-200 text-sm">
              {categories.length === 0 ? (
                <li className="py-2 text-slate-500">No fee categories defined yet.</li>
              ) : (
                categories.map((c) => (
                  <li key={c.id} className="py-2 flex items-baseline justify-between gap-2">
                    <span>
                      <strong className="text-slate-900">{c.name}</strong> · {labelize(c.frequency)}
                    </span>
                    <span className="font-mono text-xs text-slate-500">{c.code}</span>
                  </li>
                ))
              )}
            </ul>
            {canManageStructures && (
              <form
                onSubmit={(e) => void handleCreateCategory(e)}
                className="pt-4 border-t border-slate-200 space-y-2"
              >
                <div className="grid grid-cols-3 gap-2">
                  <input
                    required
                    value={catName}
                    onChange={(e) => setCatName(e.target.value)}
                    placeholder="Tuition Fee"
                    className="px-2.5 py-2 text-xs border border-slate-300 rounded-md"
                  />
                  <input
                    required
                    value={catCode}
                    onChange={(e) => setCatCode(e.target.value)}
                    placeholder="TUITION"
                    className="px-2.5 py-2 text-xs font-mono border border-slate-300 rounded-md"
                  />
                  <select
                    value={catFreq}
                    onChange={(e) => setCatFreq(e.target.value as FeeFrequency)}
                    className="px-2.5 py-2 text-xs border border-slate-300 rounded-md bg-white"
                  >
                    {FEE_FREQUENCIES.map((f) => (
                      <option key={f} value={f}>
                        {labelize(f)}
                      </option>
                    ))}
                  </select>
                </div>
                <input
                  value={catDesc}
                  onChange={(e) => setCatDesc(e.target.value)}
                  placeholder="Optional description"
                  className="w-full px-2.5 py-2 text-xs border border-slate-300 rounded-md"
                />
                <button
                  type="submit"
                  className="px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md"
                >
                  Add fee category
                </button>
              </form>
            )}
          </section>

          <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
            <h2 className="text-sm font-semibold text-slate-900">Class fee structures</h2>
            {structures.length === 0 ? (
              <p className="text-sm text-slate-500">No class fee structures configured yet.</p>
            ) : (
              <ul className="divide-y divide-slate-200 text-xs">
                {structures.map((s) => (
                  <li key={s.id} className="py-2 flex items-baseline justify-between gap-2">
                    <span>
                      <strong className="text-slate-900">{s.className}</strong> · {s.categoryName} ({s.academicYearName})
                    </span>
                    <span className="font-mono tabular-nums text-slate-700">
                      {money(s.amount)} · Day {s.dueDay}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {canManageStructures && (
              <form
                onSubmit={(e) => void handleCreateStructure(e)}
                className="pt-4 border-t border-slate-200 space-y-2"
              >
                <div className="grid grid-cols-2 gap-2">
                  <select
                    required
                    value={strYearId}
                    onChange={(e) => setStrYearId(e.target.value)}
                    className="px-2.5 py-2 text-xs border border-slate-300 rounded-md bg-white"
                  >
                    <option value="">Academic year</option>
                    {years.map((y) => (
                      <option key={y.id} value={y.id}>
                        {y.name}
                      </option>
                    ))}
                  </select>
                  <select
                    required
                    value={strClassId}
                    onChange={(e) => setStrClassId(e.target.value)}
                    className="px-2.5 py-2 text-xs border border-slate-300 rounded-md bg-white"
                  >
                    <option value="">Class</option>
                    {classes.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                  <select
                    required
                    value={strCatId}
                    onChange={(e) => setStrCatId(e.target.value)}
                    className="px-2.5 py-2 text-xs border border-slate-300 rounded-md bg-white"
                  >
                    <option value="">Fee category</option>
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="number"
                      step="0.01"
                      min="0.01"
                      required
                      value={strAmount}
                      onChange={(e) => setStrAmount(e.target.value)}
                      placeholder="Amount"
                      className="px-2 py-2 text-xs font-mono border border-slate-300 rounded-md"
                    />
                    <input
                      type="number"
                      min={1}
                      max={28}
                      required
                      value={strDueDay}
                      onChange={(e) => setStrDueDay(Number(e.target.value))}
                      aria-label="Due day of month"
                      className="px-2 py-2 text-xs font-mono border border-slate-300 rounded-md"
                    />
                  </div>
                </div>
                <button
                  type="submit"
                  className="px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md"
                >
                  Save fee structure
                </button>
              </form>
            )}
          </section>
        </div>
      )}

      {tab === 'reports' && canReadReports && (
        <div className="space-y-6">
          {!report ? (
            <p className="text-sm text-slate-500">Loading financial summary...</p>
          ) : (
            <>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                <div className="bg-white border border-slate-200 rounded-lg p-4">
                  <p className="text-xs text-slate-500">Net billed</p>
                  <p className="text-lg font-mono font-semibold tabular-nums text-slate-900 mt-1">
                    {money(report.summary.totalNet)}
                  </p>
                </div>
                <div className="bg-white border border-slate-200 rounded-lg p-4">
                  <p className="text-xs text-slate-500">Collected</p>
                  <p className="text-lg font-mono font-semibold tabular-nums text-emerald-700 mt-1">
                    {money(report.summary.totalCollected)}
                  </p>
                </div>
                <div className="bg-white border border-slate-200 rounded-lg p-4">
                  <p className="text-xs text-slate-500">Outstanding</p>
                  <p className="text-lg font-mono font-semibold tabular-nums text-slate-900 mt-1">
                    {money(report.summary.totalOutstanding)}
                  </p>
                </div>
                <div className="bg-white border border-slate-200 rounded-lg p-4">
                  <p className="text-xs text-slate-500">Waivers / Overdue</p>
                  <p className="text-lg font-mono font-semibold tabular-nums text-slate-900 mt-1">
                    {money(report.summary.totalWaivers)} · {report.summary.overdueCount}
                  </p>
                </div>
              </div>

              <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-5 py-3 border-b border-slate-200 text-sm font-semibold text-slate-900">
                  Recent immutable financial ledger
                </div>
                {report.recentLedger.length === 0 ? (
                  <p className="p-6 text-sm text-slate-500">No ledger entries recorded yet.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs text-left">
                      <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                        <tr>
                          <th className="px-5 py-2.5">Date</th>
                          <th className="px-5 py-2.5">Student</th>
                          <th className="px-5 py-2.5">Entry</th>
                          <th className="px-5 py-2.5 text-right">Debit</th>
                          <th className="px-5 py-2.5 text-right">Credit</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {report.recentLedger.map((l) => (
                          <tr key={l.id}>
                            <td className="px-5 py-2.5 font-mono tabular-nums text-slate-500">
                              {l.entryDate}
                            </td>
                            <td className="px-5 py-2.5 font-medium text-slate-900">
                              {l.studentName}
                            </td>
                            <td className="px-5 py-2.5 text-slate-700">{l.description}</td>
                            <td className="px-5 py-2.5 text-right font-mono tabular-nums">
                              {l.debitAmount > 0 ? money(l.debitAmount) : '—'}
                            </td>
                            <td className="px-5 py-2.5 text-right font-mono tabular-nums">
                              {l.creditAmount > 0 ? money(l.creditAmount) : '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      )}

      {reversingPaymentId && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <form
            onSubmit={(e) => void handleReversePayment(e)}
            className="bg-white border border-slate-200 rounded-lg p-6 w-full max-w-md space-y-4"
          >
            <h3 className="text-base font-semibold text-slate-900">Reverse payment</h3>
            <p className="text-xs text-slate-600">
              This preserves the original receipt, restores the invoice balance, and records a critical ledger reversal.
            </p>
            <textarea
              required
              minLength={3}
              rows={3}
              value={reversalReason}
              onChange={(e) => setReversalReason(e.target.value)}
              placeholder="Mandatory reversal reason..."
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setReversingPaymentId(null);
                  setReversalReason('');
                }}
                className="px-3 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-md"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 text-xs font-medium text-white bg-rose-700 hover:bg-rose-800 rounded-md"
              >
                Confirm reversal
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
