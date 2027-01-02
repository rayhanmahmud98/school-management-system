import { useCallback, useEffect, useState } from 'react';
import { Printer, Receipt, RotateCcw, XCircle } from 'lucide-react';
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
import { formatCurrency } from '../../lib/format.ts';
import { can } from '../../lib/permissions.ts';
import { AccountTransfersPanel } from './AccountTransfersPanel.tsx';
import { AccountingReportsPanel } from './AccountingReportsPanel.tsx';
import { AllocationsPanel } from './AllocationsPanel.tsx';
import { ApprovalsPanel } from './ApprovalsPanel.tsx';
import { ChartOfAccountsPanel } from './ChartOfAccountsPanel.tsx';
import { ExpenseCategoriesPanel } from './ExpenseCategoriesPanel.tsx';
import { ExpenseVouchersPanel } from './ExpenseVouchersPanel.tsx';
import { FinancialAccountsPanel } from './FinancialAccountsPanel.tsx';
import { FinanceOverviewPanel, type OverviewTargetTab } from './FinanceOverviewPanel.tsx';
import { FiscalPeriodsPanel } from './FiscalPeriodsPanel.tsx';
import { LegacyCutoverPanel } from './LegacyCutoverPanel.tsx';
import { PaymentCollectionPanel } from './PaymentCollectionPanel.tsx';
import { PaymentHistoryPanel } from './PaymentHistoryPanel.tsx';
import { PaymentImportsPanel } from './PaymentImportsPanel.tsx';
import { PaymentReversalsPanel } from './PaymentReversalsPanel.tsx';
import { ReceiptsPanel } from './ReceiptsPanel.tsx';
import { ReconciliationPanel } from './ReconciliationPanel.tsx';
import { RefundsPanel } from './RefundsPanel.tsx';
import { SingleInvoiceForm } from './SingleInvoiceForm.tsx';
import { hasStage6dPermissionUi } from './stage6dHelpers.ts';
import { hasStage6ePermissionUi } from './stage6eHelpers.ts';
import { hasStage6fPermissionUi } from './stage6fHelpers.ts';
import { hasStage6gPermissionUi } from './stage6gHelpers.ts';
import { WalletsPanel } from './WalletsPanel.tsx';
import {
  labelize,
  type FeeCategoryItem,
  type FeeStructureItem,
  type LedgerAccountItem,
} from './types.ts';

type FinanceTab =
  | 'overview'
  | 'invoices'
  | 'collect'
  | 'payments'
  | 'allocations'
  | 'receipts'
  | 'wallets'
  | 'refunds'
  | 'reversals'
  | 'structures'
  | 'accounts'
  | 'transfers'
  | 'expense_categories'
  | 'expenses'
  | 'reconciliation'
  | 'imports'
  | 'cutover'
  | 'ledger'
  | 'financial_reports'
  | 'periods'
  | 'approvals'
  | 'reports';

interface FinanceViewProps {
  currentUser: AuthenticatedUser;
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
  accountingBasis?: string;
  summary: {
    totalInvoices: number;
    totalBilled: number;
    totalWaivers: number;
    totalNet: number;
    totalCollected: number;
    totalOutstanding: number;
    overdueCount: number;
  };
  glPostedSeparateSummary?: {
    accountingBasis: 'gl_posted';
    totalInvoices: number;
    totalNet: number;
    totalCollected: number;
    totalOutstanding: number;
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

export function FinanceView({ currentUser }: FinanceViewProps) {
  const today = new Date().toISOString().slice(0, 10);
  const isStudentOrParent = currentUser.role === 'student' || currentUser.role === 'parent';

  const canManageStructures = can(currentUser, 'finance.structures.manage');
  const canManageInvoices = can(currentUser, 'finance.invoices.manage');
  const canRecordPayments = can(currentUser, 'finance.payments.record');
  const canManageWaivers = can(currentUser, 'finance.waivers.manage');
  const canReverse = can(currentUser, 'finance.payments.refund');
  const canReadReports = !isStudentOrParent && can(currentUser, 'finance.reports.read');
  const canReadAccounts = !isStudentOrParent && can(currentUser, 'finance.accounts.read');
  const canManageAccounts = !isStudentOrParent && can(currentUser, 'finance.accounts.manage');
  const canManagePeriods = !isStudentOrParent && can(currentUser, 'finance.periods.manage');
  const canManageSettings = !isStudentOrParent && can(currentUser, 'finance.settings.manage');
  const canRequestApprovals = !isStudentOrParent && can(currentUser, 'finance.approvals.request');
  const canDecideApprovals = !isStudentOrParent && can(currentUser, 'finance.approvals.decide');
  const canViewAllocations = !isStudentOrParent && (canReadReports || canRecordPayments);
  const canViewReversals =
    !isStudentOrParent &&
    (currentUser.role === 'admin' ||
      canReverse ||
      canRequestApprovals ||
      canDecideApprovals ||
      currentUser.permissions.includes('finance.payment.reverse.request') ||
      currentUser.permissions.includes('finance.payment.reverse.approve'));
  const canReadRecon =
    !isStudentOrParent && hasStage6ePermissionUi(currentUser, 'finance.reconciliation.read');
  const canSubmitRecon =
    !isStudentOrParent && hasStage6ePermissionUi(currentUser, 'finance.reconciliation.submit');
  const canAdjustRecon =
    !isStudentOrParent && hasStage6ePermissionUi(currentUser, 'finance.reconciliation.adjust');
  const canApproveRecon =
    !isStudentOrParent && hasStage6ePermissionUi(currentUser, 'finance.reconciliation.approve');
  const canReopenRecon =
    !isStudentOrParent && hasStage6ePermissionUi(currentUser, 'finance.reconciliation.reopen');
  const canReadCutover =
    !isStudentOrParent && hasStage6gPermissionUi(currentUser, 'finance.cutover.read');
  const canManageCutover =
    !isStudentOrParent && hasStage6gPermissionUi(currentUser, 'finance.cutover.manage');
  const canApproveCutover =
    !isStudentOrParent && hasStage6gPermissionUi(currentUser, 'finance.cutover.approve');
  const canViewApprovals =
    !isStudentOrParent &&
    (currentUser.role === 'admin' ||
      canReadReports ||
      canRequestApprovals ||
      canDecideApprovals ||
      canSubmitRecon ||
      canAdjustRecon ||
      canApproveRecon ||
      canReopenRecon ||
      canManageCutover ||
      canApproveCutover);
  const canViewTransfers =
    !isStudentOrParent && hasStage6dPermissionUi(currentUser, 'finance.transfers.read');
  const canViewExpenseCategories =
    !isStudentOrParent &&
    (hasStage6dPermissionUi(currentUser, 'finance.expenses.read') ||
      hasStage6dPermissionUi(currentUser, 'finance.expenses.categories.manage'));
  const canViewExpenses =
    !isStudentOrParent && hasStage6dPermissionUi(currentUser, 'finance.expenses.read');
  const canReadImports =
    !isStudentOrParent && hasStage6fPermissionUi(currentUser, 'finance.imports.read');

  const [tab, setTab] = useState<FinanceTab>(canReadReports ? 'overview' : 'invoices');
  const [focusedReceiptPaymentId, setFocusedReceiptPaymentId] = useState<string | null>(null);

  const handleOpenReceipts = useCallback((paymentId: string) => {
    setFocusedReceiptPaymentId(paymentId);
    setTab('receipts');
  }, []);

  const handleOverviewNavigate = useCallback((next: OverviewTargetTab) => {
    setTab(next);
  }, []);
  const [lastIssuedPayment, setLastIssuedPayment] = useState<{
    paymentId: string;
    legacyReceiptNumber: string;
    receiptNumbers: string[];
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [years, setYears] = useState<AcademicYearRecord[]>([]);
  const [classes, setClasses] = useState<ClassRecord[]>([]);
  const [categories, setCategories] = useState<FeeCategoryItem[]>([]);
  const [structures, setStructures] = useState<FeeStructureItem[]>([]);
  const [revenueAccounts, setRevenueAccounts] = useState<LedgerAccountItem[]>([]);
  const [showArchivedStructures, setShowArchivedStructures] = useState(false);
  const [showSingleInvoiceForm, setShowSingleInvoiceForm] = useState(false);
  const [invoices, setInvoices] = useState<InvoiceListItem[]>([]);
  const [invoiceTotal, setInvoiceTotal] = useState(0);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [selectedInvoice, setSelectedInvoice] = useState<InvoiceDetail | null>(null);
  const [report, setReport] = useState<FinanceReport | null>(null);
  const [currencySymbol, setCurrencySymbol] = useState<string>('');

  const money = useCallback(
    (val: number | string): string => formatCurrency(val, currencySymbol),
    [currencySymbol],
  );

  // Category form & inline edit
  const [catName, setCatName] = useState('');
  const [catCode, setCatCode] = useState('');
  const [catFreq, setCatFreq] = useState<FeeFrequency>('monthly');
  const [catDesc, setCatDesc] = useState('');
  const [catLedgerId, setCatLedgerId] = useState('');
  const [editingCategoryId, setEditingCategoryId] = useState<string | null>(null);
  const [editCatName, setEditCatName] = useState('');
  const [editCatFreq, setEditCatFreq] = useState<FeeFrequency>('monthly');
  const [editCatLedgerId, setEditCatLedgerId] = useState('');

  // Structure form & inline edit
  const [strYearId, setStrYearId] = useState('');
  const [strClassId, setStrClassId] = useState('');
  const [strCatId, setStrCatId] = useState('');
  const [strAmount, setStrAmount] = useState('');
  const [strDueDay, setStrDueDay] = useState(10);
  const [editingStructureId, setEditingStructureId] = useState<string | null>(null);
  const [editStrAmount, setEditStrAmount] = useState('');
  const [editStrDueDay, setEditStrDueDay] = useState(10);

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

  // Reversal & cancel modals
  const [reversingPaymentId, setReversingPaymentId] = useState<string | null>(null);
  const [reversalReason, setReversalReason] = useState('');
  const [cancellingInvoice, setCancellingInvoice] = useState<InvoiceDetail | null>(null);
  const [cancelReason, setCancelReason] = useState('');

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
      const archQs = showArchivedStructures ? '?includeArchived=true' : '';
      const [catRes, strRes] = await Promise.all([
        apiRequest<{ items: FeeCategoryItem[] }>(`/api/finance/categories${archQs}`),
        apiRequest<{ items: FeeStructureItem[] }>(`/api/finance/structures${archQs}`),
      ]);
      setCategories(catRes.items);
      setStructures(strRes.items);

      if (canReadReports) {
        void apiRequest<{ items: LedgerAccountItem[] }>(
          '/api/finance/ledger/accounts?type=revenue&active=true',
        )
          .then((res) => setRevenueAccounts(res.items))
          .catch(() => setRevenueAccounts([]));
      }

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
  }, [currentUser, strYearId, bulkYearId, showArchivedStructures, canReadReports]);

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
    let active = true;
    void apiRequest<{ currencySymbol?: string }>('/api/settings')
      .then((res) => {
        if (active && typeof res?.currencySymbol === 'string') {
          setCurrencySymbol(res.currencySymbol);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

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
          ledgerAccountId: catLedgerId || null,
        }),
      });
      setNotice('Fee category created.');
      setCatName('');
      setCatCode('');
      setCatDesc('');
      setCatLedgerId('');
      await loadStructuresAndRefs();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to create category.');
    }
  }

  async function handleSaveCategoryEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editingCategoryId) return;
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/finance/categories/${editingCategoryId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: editCatName.trim(),
          frequency: editCatFreq,
          ledgerAccountId: editCatLedgerId || null,
        }),
      });
      setNotice('Fee category updated.');
      setEditingCategoryId(null);
      await loadStructuresAndRefs();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to update fee category.');
    }
  }

  async function handleToggleCategoryArchive(cat: FeeCategoryItem) {
    setError(null);
    setNotice(null);
    const nextStatus = cat.status === 'active' ? 'archived' : 'active';
    try {
      await apiRequest(`/api/finance/categories/${cat.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      setNotice(`Fee category ${nextStatus === 'archived' ? 'archived' : 'restored'}.`);
      await loadStructuresAndRefs();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to change category status.');
    }
  }

  async function handleSaveStructureEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editingStructureId) return;
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/finance/structures/${editingStructureId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          amount: Number(editStrAmount),
          dueDay: editStrDueDay,
        }),
      });
      setNotice('Fee structure updated.');
      setEditingStructureId(null);
      await loadStructuresAndRefs();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to update fee structure.');
    }
  }

  async function handleToggleStructureArchive(str: FeeStructureItem) {
    setError(null);
    setNotice(null);
    const nextStatus = str.status === 'active' ? 'archived' : 'active';
    try {
      await apiRequest(`/api/finance/structures/${str.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      setNotice(`Fee structure ${nextStatus === 'archived' ? 'archived' : 'restored'}.`);
      await loadStructuresAndRefs();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to change structure status.');
    }
  }

  async function handleCancelInvoice(e: React.FormEvent) {
    e.preventDefault();
    if (!cancellingInvoice) return;
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/finance/invoices/${cancellingInvoice.id}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason: cancelReason }),
      });
      setNotice(`Invoice ${cancellingInvoice.invoiceNumber} cancelled.`);
      setCancellingInvoice(null);
      setCancelReason('');
      await openInvoice(cancellingInvoice.id);
      await loadInvoices();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to cancel invoice.');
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
      const res = await apiRequest<{
        paymentId?: string;
        receiptNumber: string;
        receipts?: Array<{ receiptNumber: string; receiptType: string }>;
      }>('/api/finance/payments', {
        method: 'POST',
        body: JSON.stringify({
          invoiceId: selectedInvoice.id,
          amount: Number(payAmount),
          paymentMethod: payMethod,
          referenceNumber: payRef || null,
          paymentDate: payDate,
        }),
      });
      if (res.paymentId && res.receipts && res.receipts.length > 0) {
        const nums = res.receipts.map((r) => r.receiptNumber);
        setLastIssuedPayment({
          paymentId: res.paymentId,
          legacyReceiptNumber: res.receiptNumber,
          receiptNumbers: nums,
        });
        setNotice(`Payment recorded. Dual receipts issued: ${nums.join(' & ')}`);
      } else {
        setLastIssuedPayment(null);
        setNotice(`Payment recorded. Receipt issued: ${res.receiptNumber}`);
      }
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
      const res = await apiRequest<{
        approvalRequired?: boolean;
        approvalRequestNumber?: string;
      }>(`/api/finance/invoices/${selectedInvoice.id}/waivers`, {
        method: 'POST',
        body: JSON.stringify({
          waiverType,
          amount: Number(waiverAmount),
          reason: waiverReason,
        }),
      });
      if (res.approvalRequired) {
        setNotice(
          `Waiver submitted for maker/checker approval${res.approvalRequestNumber ? ` (${res.approvalRequestNumber})` : ''}. A second authorized user must approve before GL posting.`,
        );
      } else {
        setNotice('Waiver applied and logged.');
      }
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
      const res = await apiRequest<{ approvalRequest?: { requestNumber?: string } }>(
        `/api/finance/payments/${reversingPaymentId}/reverse`,
        {
          method: 'POST',
          body: JSON.stringify({ reason: reversalReason }),
        },
      );
      const reqNum = res.approvalRequest?.requestNumber;
      setNotice(
        reqNum
          ? `Payment reversal request ${reqNum} submitted for independent second-user approval.`
          : 'Payment reversal request submitted for independent second-user approval.',
      );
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
            Fee billing, Chart of Accounts, fiscal periods, financial accounts, and maker/checker approvals.
          </p>
        </div>

        <div className="border-b border-slate-200 flex overflow-x-auto gap-5">
          {canReadReports && (
            <button
              type="button"
              onClick={() => setTab('overview')}
              className={`pb-3 text-sm font-medium border-b-2 whitespace-nowrap ${
                tab === 'overview'
                  ? 'border-blue-700 text-blue-700'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              Overview
            </button>
          )}
          <button
            type="button"
            onClick={() => setTab('invoices')}
            className={`pb-3 text-sm font-medium border-b-2 whitespace-nowrap ${
              tab === 'invoices'
                ? 'border-blue-700 text-blue-700'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            {isStudentOrParent ? 'My fee invoices' : 'Invoices'}
          </button>
          {!isStudentOrParent && canRecordPayments && (
            <button
              type="button"
              onClick={() => setTab('collect')}
              className={`pb-3 text-sm font-medium border-b-2 whitespace-nowrap ${
                tab === 'collect'
                  ? 'border-indigo-600 text-indigo-700'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              Collect payment
            </button>
          )}
          <button
            type="button"
            onClick={() => setTab('payments')}
            className={`pb-3 text-sm font-medium border-b-2 whitespace-nowrap ${
              tab === 'payments'
                ? 'border-blue-700 text-blue-700'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            {isStudentOrParent ? 'My payments' : 'Payments'}
          </button>
          {canViewAllocations && (
            <button
              type="button"
              onClick={() => setTab('allocations')}
              className={`pb-3 text-sm font-medium border-b-2 whitespace-nowrap ${
                tab === 'allocations'
                  ? 'border-blue-700 text-blue-700'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              Allocations
            </button>
          )}
          <button
            type="button"
            onClick={() => setTab('receipts')}
            className={`pb-3 text-sm font-medium border-b-2 whitespace-nowrap ${
              tab === 'receipts'
                ? 'border-indigo-600 text-indigo-700'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            {isStudentOrParent ? 'My receipts' : 'Receipts'}
          </button>
          <button
            type="button"
            onClick={() => setTab('wallets')}
            className={`pb-3 text-sm font-medium border-b-2 whitespace-nowrap ${
              tab === 'wallets'
                ? 'border-blue-700 text-blue-700'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            {isStudentOrParent ? 'My wallet' : 'Wallets'}
          </button>
          <button
            type="button"
            onClick={() => setTab('refunds')}
            className={`pb-3 text-sm font-medium border-b-2 whitespace-nowrap ${
              tab === 'refunds'
                ? 'border-blue-700 text-blue-700'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            {isStudentOrParent ? 'My refunds' : 'Refunds'}
          </button>
          {canViewReversals && (
            <button
              type="button"
              onClick={() => setTab('reversals')}
              className={`pb-3 text-sm font-medium border-b-2 whitespace-nowrap ${
                tab === 'reversals'
                  ? 'border-rose-700 text-rose-700'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              Reversals
            </button>
          )}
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
          {canReadAccounts && (
            <button
              type="button"
              onClick={() => setTab('accounts')}
              className={`pb-3 text-sm font-medium border-b-2 whitespace-nowrap ${
                tab === 'accounts'
                  ? 'border-blue-700 text-blue-700'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              Accounts
            </button>
          )}
          {canViewTransfers && (
            <button
              type="button"
              onClick={() => setTab('transfers')}
              className={`pb-3 text-sm font-medium border-b-2 whitespace-nowrap ${
                tab === 'transfers'
                  ? 'border-indigo-600 text-indigo-700'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              Transfers
            </button>
          )}
          {canViewExpenseCategories && (
            <button
              type="button"
              onClick={() => setTab('expense_categories')}
              className={`pb-3 text-sm font-medium border-b-2 whitespace-nowrap ${
                tab === 'expense_categories'
                  ? 'border-indigo-600 text-indigo-700'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              Expense categories
            </button>
          )}
          {canViewExpenses && (
            <button
              type="button"
              onClick={() => setTab('expenses')}
              className={`pb-3 text-sm font-medium border-b-2 whitespace-nowrap ${
                tab === 'expenses'
                  ? 'border-indigo-600 text-indigo-700'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              Expense vouchers
            </button>
          )}
          {canReadRecon && (
            <button
              type="button"
              onClick={() => setTab('reconciliation')}
              className={`pb-3 text-sm font-medium border-b-2 whitespace-nowrap ${
                tab === 'reconciliation'
                  ? 'border-indigo-600 text-indigo-700'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              Reconciliation
            </button>
          )}
          {canReadImports && (
            <button
              type="button"
              onClick={() => setTab('imports')}
              className={`pb-3 text-sm font-medium border-b-2 whitespace-nowrap ${
                tab === 'imports'
                  ? 'border-indigo-600 text-indigo-700'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              Payment imports
            </button>
          )}
          {canReadCutover && (
            <button
              type="button"
              onClick={() => setTab('cutover')}
              className={`pb-3 text-sm font-medium border-b-2 whitespace-nowrap ${
                tab === 'cutover'
                  ? 'border-indigo-600 text-indigo-700'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              Legacy cutover
            </button>
          )}
          {canReadReports && (
            <button
              type="button"
              onClick={() => setTab('ledger')}
              className={`pb-3 text-sm font-medium border-b-2 whitespace-nowrap ${
                tab === 'ledger'
                  ? 'border-blue-700 text-blue-700'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              General ledger
            </button>
          )}
          {canReadReports && (
            <button
              type="button"
              onClick={() => setTab('periods')}
              className={`pb-3 text-sm font-medium border-b-2 whitespace-nowrap ${
                tab === 'periods'
                  ? 'border-blue-700 text-blue-700'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              Fiscal periods
            </button>
          )}
          {canViewApprovals && (
            <button
              type="button"
              onClick={() => setTab('approvals')}
              className={`pb-3 text-sm font-medium border-b-2 whitespace-nowrap ${
                tab === 'approvals'
                  ? 'border-blue-700 text-blue-700'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              Approvals
            </button>
          )}
          {canReadReports && (
            <button
              type="button"
              onClick={() => setTab('financial_reports')}
              className={`pb-3 text-sm font-medium border-b-2 whitespace-nowrap ${
                tab === 'financial_reports'
                  ? 'border-indigo-600 text-indigo-700'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              Financial reports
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
              Legacy unposted reports
            </button>
          )}
        </div>

        {error && (
          <div className="p-3 text-sm text-rose-800 bg-rose-50 border border-rose-200 rounded-md">
            {error}
          </div>
        )}
        {notice && (
          <div className="p-3 text-sm text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-md flex flex-wrap items-center justify-between gap-2">
            <span>{notice}</span>
            {lastIssuedPayment && (
              <button
                type="button"
                onClick={() => {
                  setFocusedReceiptPaymentId(lastIssuedPayment.paymentId);
                  setTab('receipts');
                }}
                className="px-2.5 py-1 text-xs font-medium text-white bg-indigo-600 rounded hover:bg-indigo-700 whitespace-nowrap"
              >
                Open Dual Receipts
              </button>
            )}
          </div>
        )}
      </div>

      {tab === 'overview' && canReadReports && (
        <FinanceOverviewPanel money={money} onNavigate={handleOverviewNavigate} />
      )}

      {tab === 'collect' && !isStudentOrParent && canRecordPayments && (
        <PaymentCollectionPanel
          currentUser={currentUser}
          today={today}
          money={money}
          onOpenReceipts={handleOpenReceipts}
          onOpenPaymentsHistory={() => setTab('payments')}
        />
      )}

      {tab === 'payments' && (
        <PaymentHistoryPanel
          currentUser={currentUser}
          today={today}
          money={money}
          onOpenReceipts={handleOpenReceipts}
        />
      )}

      {tab === 'allocations' && canViewAllocations && (
        <AllocationsPanel currentUser={currentUser} money={money} />
      )}

      {tab === 'receipts' && (
        <ReceiptsPanel
          currentUser={currentUser}
          money={money}
          initialPaymentId={focusedReceiptPaymentId}
          onClearInitialPayment={() => setFocusedReceiptPaymentId(null)}
        />
      )}

      {tab === 'wallets' && (
        <WalletsPanel currentUser={currentUser} today={today} money={money} />
      )}

      {tab === 'refunds' && (
        <RefundsPanel currentUser={currentUser} today={today} money={money} />
      )}

      {tab === 'reversals' && canViewReversals && (
        <PaymentReversalsPanel currentUser={currentUser} money={money} />
      )}

      {tab === 'invoices' && (
        <div className="space-y-6">
          {canManageInvoices && (
            <div className="print:hidden space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-slate-600">
                  Existing student billing workflow (separate from new GL until Stage 6G cutover).
                </span>
                <button
                  type="button"
                  onClick={() => setShowSingleInvoiceForm((v) => !v)}
                  className="px-3 py-1.5 text-xs font-medium text-blue-700 bg-white border border-blue-200 hover:bg-blue-50 rounded-md"
                >
                  {showSingleInvoiceForm ? 'Hide single invoice form' : 'Create single invoice'}
                </button>
              </div>
              {showSingleInvoiceForm && (
                <SingleInvoiceForm
                  years={years}
                  categories={categories}
                  defaultYearId={bulkYearId}
                  today={today}
                  money={money}
                  onError={setError}
                  onCreated={async (invoiceNumber) => {
                    setNotice(`Single invoice ${invoiceNumber} created.`);
                    setShowSingleInvoiceForm(false);
                    await loadInvoices();
                  }}
                />
              )}
              <form
                onSubmit={(e) => void handleBulkGenerate(e)}
                className="bg-white border border-slate-200 rounded-lg p-5 space-y-3"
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
            </div>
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
                  {canManageInvoices &&
                    selectedInvoice.status !== 'cancelled' &&
                    selectedInvoice.paidAmount === 0 &&
                    selectedInvoice.balanceAmount > 0 && (
                      <button
                        type="button"
                        onClick={() => setCancellingInvoice(selectedInvoice)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-rose-700 border border-rose-200 hover:bg-rose-50 rounded-md"
                      >
                        <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                        Cancel invoice
                      </button>
                    )}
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
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs text-slate-600">
              Map fee categories to revenue ledger accounts (e.g. 4010 Tuition, 4050 Library Fines).
            </p>
            <label className="inline-flex items-center gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={showArchivedStructures}
                onChange={(e) => setShowArchivedStructures(e.target.checked)}
              />
              Show archived
            </label>
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
              <h2 className="text-sm font-semibold text-slate-900">Fee categories</h2>
              <ul className="divide-y divide-slate-200 text-xs">
                {categories.length === 0 ? (
                  <li className="py-2 text-slate-500">No fee categories defined yet.</li>
                ) : (
                  categories.map((c) => (
                    <li key={c.id} className="py-2.5 space-y-1">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <strong className="text-slate-900">{c.name}</strong> ·{' '}
                          {labelize(c.frequency)}
                          {c.status === 'archived' && (
                            <span className="ml-2 text-amber-700 font-medium">(Archived)</span>
                          )}
                          <span className="block text-slate-500 font-mono">
                            {c.code}
                            {c.ledgerAccountCode
                              ? ` → GL ${c.ledgerAccountCode} (${c.ledgerAccountName})`
                              : ' → Unmapped (default 4000)'}
                          </span>
                        </div>
                        {canManageStructures && (
                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingCategoryId(c.id);
                                setEditCatName(c.name);
                                setEditCatFreq(c.frequency as FeeFrequency);
                                setEditCatLedgerId(c.ledgerAccountId ?? '');
                              }}
                              className="text-blue-700 hover:underline"
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleToggleCategoryArchive(c)}
                              className="text-slate-600 hover:text-slate-900 hover:underline"
                            >
                              {c.status === 'active' ? 'Archive' : 'Restore'}
                            </button>
                          </div>
                        )}
                      </div>
                      {editingCategoryId === c.id && canManageStructures && (
                        <form
                          onSubmit={(e) => void handleSaveCategoryEdit(e)}
                          className="pt-2 flex flex-wrap gap-2 items-center"
                        >
                          <input
                            required
                            aria-label="Edit category name"
                            value={editCatName}
                            onChange={(e) => setEditCatName(e.target.value)}
                            className="px-2 py-1 text-xs border border-slate-300 rounded-md"
                          />
                          <select
                            aria-label="Edit category frequency"
                            value={editCatFreq}
                            onChange={(e) => setEditCatFreq(e.target.value as FeeFrequency)}
                            className="px-2 py-1 text-xs border border-slate-300 rounded-md bg-white"
                          >
                            {FEE_FREQUENCIES.map((f) => (
                              <option key={f} value={f}>
                                {labelize(f)}
                              </option>
                            ))}
                          </select>
                          <select
                            aria-label="Edit category ledger account"
                            value={editCatLedgerId}
                            onChange={(e) => setEditCatLedgerId(e.target.value)}
                            className="px-2 py-1 text-xs border border-slate-300 rounded-md bg-white"
                          >
                            <option value="">No GL mapping</option>
                            {revenueAccounts.map((acc) => (
                              <option key={acc.id} value={acc.id}>
                                {acc.code} — {acc.name}
                              </option>
                            ))}
                          </select>
                          <button
                            type="submit"
                            className="px-2.5 py-1 text-xs font-medium text-white bg-blue-700 rounded-md"
                          >
                            Save
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingCategoryId(null)}
                            className="text-xs text-slate-600"
                          >
                            Cancel
                          </button>
                        </form>
                      )}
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
                  <select
                    aria-label="Revenue ledger account mapping"
                    value={catLedgerId}
                    onChange={(e) => setCatLedgerId(e.target.value)}
                    className="w-full px-2.5 py-2 text-xs border border-slate-300 rounded-md bg-white"
                  >
                    <option value="">Map to revenue GL account (optional)</option>
                    {revenueAccounts.map((acc) => (
                      <option key={acc.id} value={acc.id}>
                        {acc.code} — {acc.name}
                      </option>
                    ))}
                  </select>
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
                    <li key={s.id} className="py-2.5 space-y-1">
                      <div className="flex items-start justify-between gap-2">
                        <span>
                          <strong className="text-slate-900">{s.className}</strong> ·{' '}
                          {s.categoryName} ({s.academicYearName})
                          {s.status === 'archived' && (
                            <span className="ml-2 text-amber-700 font-medium">(Archived)</span>
                          )}
                        </span>
                        <div className="flex items-center gap-3 shrink-0">
                          <span className="font-mono tabular-nums text-slate-700">
                            {money(s.amount)} · Day {s.dueDay}
                          </span>
                          {canManageStructures && (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingStructureId(s.id);
                                  setEditStrAmount(String(s.amount));
                                  setEditStrDueDay(s.dueDay);
                                }}
                                className="text-blue-700 hover:underline"
                              >
                                Edit
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleToggleStructureArchive(s)}
                                className="text-slate-600 hover:text-slate-900 hover:underline"
                              >
                                {s.status === 'active' ? 'Archive' : 'Restore'}
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                      {editingStructureId === s.id && canManageStructures && (
                        <form
                          onSubmit={(e) => void handleSaveStructureEdit(e)}
                          className="pt-2 flex flex-wrap gap-2 items-center"
                        >
                          <input
                            type="number"
                            step="0.01"
                            min="0.01"
                            required
                            aria-label="Edit structure amount"
                            value={editStrAmount}
                            onChange={(e) => setEditStrAmount(e.target.value)}
                            className="w-28 px-2 py-1 text-xs font-mono border border-slate-300 rounded-md"
                          />
                          <input
                            type="number"
                            min={1}
                            max={28}
                            required
                            aria-label="Edit structure due day"
                            value={editStrDueDay}
                            onChange={(e) => setEditStrDueDay(Number(e.target.value))}
                            className="w-20 px-2 py-1 text-xs font-mono border border-slate-300 rounded-md"
                          />
                          <button
                            type="submit"
                            className="px-2.5 py-1 text-xs font-medium text-white bg-blue-700 rounded-md"
                          >
                            Save
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingStructureId(null)}
                            className="text-xs text-slate-600"
                          >
                            Cancel
                          </button>
                        </form>
                      )}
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
                      {categories
                        .filter((c) => c.status === 'active')
                        .map((c) => (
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
        </div>
      )}

      {tab === 'accounts' && canReadAccounts && (
        <FinancialAccountsPanel canManage={canManageAccounts} today={today} money={money} />
      )}

      {tab === 'transfers' && canViewTransfers && (
        <AccountTransfersPanel currentUser={currentUser} today={today} money={money} />
      )}

      {tab === 'expense_categories' && canViewExpenseCategories && (
        <ExpenseCategoriesPanel currentUser={currentUser} />
      )}

      {tab === 'expenses' && canViewExpenses && (
        <ExpenseVouchersPanel currentUser={currentUser} today={today} money={money} />
      )}

      {tab === 'reconciliation' && canReadRecon && (
        <ReconciliationPanel
          currentUser={currentUser}
          today={today}
          money={money}
          canOpenSharedApprovals={canViewApprovals}
          onOpenSharedApprovals={() => setTab('approvals')}
        />
      )}

      {tab === 'imports' && canReadImports && (
        <PaymentImportsPanel
          currentUser={currentUser}
          today={today}
          money={money}
          onOpenReceipts={handleOpenReceipts}
        />
      )}

      {tab === 'cutover' && canReadCutover && (
        <LegacyCutoverPanel
          currentUser={currentUser}
          today={today}
          canOpenSharedApprovals={canViewApprovals || canApproveCutover || canManageCutover}
          onOpenSharedApprovals={() => setTab('approvals')}
        />
      )}

      {tab === 'ledger' && canReadReports && (
        <ChartOfAccountsPanel
          canManageSettings={canManageSettings}
          canRequestApprovals={canRequestApprovals}
          today={today}
          money={money}
        />
      )}

      {tab === 'periods' && canReadReports && (
        <FiscalPeriodsPanel canManagePeriods={canManagePeriods} />
      )}

      {(tab === 'approvals' && (canViewApprovals || canApproveCutover || canManageCutover)) && (
        <ApprovalsPanel
          currentUser={currentUser}
          canDecide={canDecideApprovals || canApproveRecon || canReopenRecon || canApproveCutover}
          canRequest={canRequestApprovals || canSubmitRecon || canAdjustRecon || canReopenRecon || canManageCutover}
          money={money}
        />
      )}

      {tab === 'financial_reports' && canReadReports && (
        <AccountingReportsPanel currentUser={currentUser} today={today} money={money} />
      )}

      {tab === 'reports' && canReadReports && (
        <div className="space-y-6">
          {!report ? (
            <p className="text-sm text-slate-500">Loading legacy unposted summary...</p>
          ) : (
            <>
              <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-700">
                <strong className="text-slate-900">Legacy unposted scope only.</strong> These figures
                include strictly pre-cutover <span className="font-mono">legacy_unposted</span> invoices
                and payments. Do not add them to GL-posted statements in Financial reports.
              </div>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                <div className="bg-white border border-slate-200 rounded-lg p-4">
                  <p className="text-xs text-slate-500">Net billed (Legacy unposted)</p>
                  <p className="text-lg font-mono font-semibold tabular-nums text-slate-900 mt-1">
                    {money(report.summary.totalNet)}
                  </p>
                </div>
                <div className="bg-white border border-slate-200 rounded-lg p-4">
                  <p className="text-xs text-slate-500">Collected (Legacy unposted)</p>
                  <p className="text-lg font-mono font-semibold tabular-nums text-emerald-700 mt-1">
                    {money(report.summary.totalCollected)}
                  </p>
                </div>
                <div className="bg-white border border-slate-200 rounded-lg p-4">
                  <p className="text-xs text-slate-500">Outstanding (Legacy unposted)</p>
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

              {report.glPostedSeparateSummary && (
                <section className="bg-slate-50/70 border border-slate-200 rounded-lg p-4 flex flex-wrap items-center justify-between gap-4 text-xs">
                  <div>
                    <p className="font-semibold text-slate-900">
                      GL-Posted Invoices (Shown Separately — Not Included Above)
                    </p>
                    <p className="text-slate-500">
                      {report.glPostedSeparateSummary.totalInvoices} gl_posted invoice(s) tracked in posted GL.
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-5 font-mono tabular-nums">
                    <span>Net: <strong>{money(report.glPostedSeparateSummary.totalNet)}</strong></span>
                    <span>Collected: <strong className="text-emerald-700">{money(report.glPostedSeparateSummary.totalCollected)}</strong></span>
                    <span>Outstanding: <strong>{money(report.glPostedSeparateSummary.totalOutstanding)}</strong></span>
                  </div>
                </section>
              )}

              <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-5 py-3 border-b border-slate-200 text-sm font-semibold text-slate-900">
                  Legacy unposted student sub-ledger entries (008_fees_finance.sql)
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
            <h3 className="text-base font-semibold text-slate-900">Request payment reversal</h3>
            <p className="text-xs text-slate-600">
              Submits a maker/checker approval request. Once approved by a second distinct authorized user, the original receipt is preserved, allocations are reversed, invoice balance is restored, and an accounting reversal is posted.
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
                Submit reversal request
              </button>
            </div>
          </form>
        </div>
      )}
      {cancellingInvoice && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <form
            onSubmit={(e) => void handleCancelInvoice(e)}
            className="bg-white border border-slate-200 rounded-lg p-6 w-full max-w-md space-y-4"
          >
            <h3 className="text-base font-semibold text-slate-900">
              Cancel invoice {cancellingInvoice.invoiceNumber}
            </h3>
            <p className="text-xs text-slate-600">
              Only unpaid invoices with zero collected payments can be cancelled. The cancellation is logged permanently in the legacy student sub-ledger.
            </p>
            <textarea
              required
              minLength={3}
              rows={3}
              aria-label="Invoice cancellation reason"
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              placeholder="Mandatory cancellation reason..."
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setCancellingInvoice(null);
                  setCancelReason('');
                }}
                className="px-3 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-md"
              >
                Keep invoice
              </button>
              <button
                type="submit"
                className="px-4 py-2 text-xs font-medium text-white bg-rose-700 hover:bg-rose-800 rounded-md"
              >
                Confirm cancellation
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
