import { Router, type Request } from 'express';
import { z } from 'zod';
import { uuidParamsSchema } from '../../shared/schemas/admin.ts';
import {
  applyWaiverSchema,
  cancelInvoiceSchema,
  collectPaymentSchema,
  confirmPaymentSchema,
  createFeeCategorySchema,
  createFeeStructureSchema,
  createPaymentAllocationSchema,
  createSingleInvoiceSchema,
  generateBulkInvoicesSchema,
  listAllocationsQuerySchema,
  listInvoicesQuerySchema,
  listPaymentsQuerySchema,
  listReceiptsQuerySchema,
  printReceiptSchema,
  recordPaymentSchema,
  reprintReceiptSchema,
  reversePaymentSchema,
  updateFeeCategorySchema,
  updateFeeStructureSchema,
} from '../../shared/schemas/finance.ts';
import { canViewAllFeeStructures } from '../lib/accessControl.ts';
import { AppError } from '../lib/errors.ts';
import { requireAuth, requirePermission } from '../middleware/auth.ts';
import { parseWithZod, validate } from '../middleware/validate.ts';
import type { ActorAuthContext } from '../repositories/accountingRepository.ts';
import {
  applyFeeWaiver,
  cancelInvoice,
  createFeeCategory,
  createFeeStructure,
  createSingleInvoice,
  generateBulkClassInvoices,
  getFinanceSummaryReport,
  getInvoiceDetail,
  listFeeCategories,
  listFeeStructures,
  listInvoices,
  recordFeePayment,
  updateFeeCategory,
  updateFeeStructure,
} from '../repositories/financeRepository.ts';
import {
  collectPayment,
  confirmPayment,
  createPaymentAllocation,
  getAllocationDetail,
  getPaymentBalanceSummary,
  getPaymentDetail,
  getStudentOutstandingInvoices,
  listAllocations,
  listPaymentAllocations,
  listPayments,
  requestPaymentReversal,
} from '../services/financePaymentService.ts';
import {
  getInstitutionalReceiptForPayment,
  getReceiptDetail,
  getReceiptPrintHistory,
  listPaymentReceipts,
  listReceipts,
  listStudentReceipts,
  recordReceiptPrint,
} from '../services/financeReceiptService.ts';
import { financeAccountingRouter } from './financeAccounting.routes.ts';
import { financeLegacyCutoverRouter } from './financeLegacyCutover.routes.ts';
import { financePaymentImportsRouter } from './financePaymentImports.routes.ts';
import { financeReconciliationRouter } from './financeReconciliation.routes.ts';
import { financeReportsRouter } from './financeReports.routes.ts';
import { financeTransferExpenseRouter } from './financeTransferExpense.routes.ts';
import { financeWalletRefundRouter } from './financeWalletRefund.routes.ts';

export const financeRouter = Router();

financeRouter.use(requireAuth);

function getActor(req: Request): ActorAuthContext {
  return {
    userId: req.auth!.user.id,
    role: req.auth!.user.role,
    permissions: req.auth!.user.permissions,
  };
}

function requireStaffAllocationRead(req: Request): void {
  const { role, permissions } = req.auth!.user;
  if (role === 'student' || role === 'parent') {
    throw new AppError(403, 'FORBIDDEN', 'You do not have permission to view school-wide allocations.');
  }
  const allowed =
    role === 'admin' ||
    permissions.includes('finance.reports.read') ||
    permissions.includes('finance.payments.record');
  if (!allowed) {
    throw new AppError(403, 'FORBIDDEN', 'You do not have permission to view payment allocations.');
  }
}

function requirePaymentReversalRequestPermission(req: Request): void {
  const { role, permissions } = req.auth!.user;
  if (role === 'student' || role === 'parent') {
    throw new AppError(403, 'FORBIDDEN', 'You do not have permission to request payment reversals.');
  }
  const allowed =
    role === 'admin' ||
    permissions.includes('finance.payments.refund') ||
    permissions.includes('finance.approvals.request');
  if (!allowed) {
    throw new AppError(403, 'FORBIDDEN', 'You do not have permission to request payment reversals.');
  }
}

const studentIdParamsSchema = z.object({
  studentId: z.string().uuid('Invalid student ID.'),
});

function getMeta(req: Request) {
  return {
    actorUserId: req.auth!.user.id,
    ipAddress: typeof req.ip === 'string' && req.ip.trim() ? req.ip.trim().slice(0, 128) : null,
    userAgent:
      typeof req.headers['user-agent'] === 'string'
        ? req.headers['user-agent'].trim().slice(0, 512)
        : null,
  };
}

const structuresQuerySchema = z.object({
  academicYearId: z.string().uuid('Invalid academic year ID.').optional(),
  includeArchived: z.enum(['true', 'false']).optional(),
});

// Fee categories & structures
financeRouter.get('/categories', requirePermission('finance.read'), async (req, res) => {
  if (!canViewAllFeeStructures(req.auth!.user.role, req.auth!.user.permissions)) {
    throw new AppError(403, 'FORBIDDEN', 'You do not have permission to view school-wide fee categories.');
  }
  const includeArchived = req.query.includeArchived === 'true';
  const items = await listFeeCategories(includeArchived);
  res.status(200).json({ items });
});

financeRouter.post(
  '/categories',
  requirePermission('finance.structures.manage'),
  validate({ body: createFeeCategorySchema }),
  async (req, res) => {
    const id = await createFeeCategory(req.body, getMeta(req));
    res.status(201).json({ id });
  },
);

financeRouter.patch(
  '/categories/:id',
  requirePermission('finance.structures.manage'),
  validate({ body: updateFeeCategorySchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    await updateFeeCategory(id, req.body, getMeta(req));
    res.status(200).json({ success: true });
  },
);

financeRouter.get('/structures', requirePermission('finance.read'), async (req, res) => {
  if (!canViewAllFeeStructures(req.auth!.user.role, req.auth!.user.permissions)) {
    throw new AppError(403, 'FORBIDDEN', 'You do not have permission to view school-wide fee structures.');
  }
  const rawAcademicYearId =
    typeof req.query.academicYearId === 'string' && req.query.academicYearId.length > 0
      ? req.query.academicYearId
      : undefined;
  const rawIncludeArchived =
    req.query.includeArchived === 'true' || req.query.includeArchived === 'false'
      ? req.query.includeArchived
      : undefined;
  const { academicYearId, includeArchived } = parseWithZod(structuresQuerySchema, {
    academicYearId: rawAcademicYearId,
    includeArchived: rawIncludeArchived,
  });
  const items = await listFeeStructures(academicYearId, includeArchived === 'true');
  res.status(200).json({ items });
});

financeRouter.post(
  '/structures',
  requirePermission('finance.structures.manage'),
  validate({ body: createFeeStructureSchema }),
  async (req, res) => {
    const id = await createFeeStructure(req.body, getMeta(req));
    res.status(201).json({ id });
  },
);

financeRouter.patch(
  '/structures/:id',
  requirePermission('finance.structures.manage'),
  validate({ body: updateFeeStructureSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    await updateFeeStructure(id, req.body, getMeta(req));
    res.status(200).json({ success: true });
  },
);

// Reports & immutable ledger
financeRouter.get('/reports/summary', requirePermission('finance.reports.read'), async (_req, res) => {
  const report = await getFinanceSummaryReport();
  res.status(200).json(report);
});

// Invoices (list & detail enforce student/parent object-level ownership)
financeRouter.get('/invoices', requirePermission('finance.read'), async (req, res) => {
  const filters = parseWithZod(listInvoicesQuerySchema, req.query);
  const result = await listInvoices(filters, {
    id: req.auth!.user.id,
    role: req.auth!.user.role,
  });
  res.status(200).json(result);
});

financeRouter.post(
  '/invoices',
  requirePermission('finance.invoices.manage'),
  validate({ body: createSingleInvoiceSchema }),
  async (req, res) => {
    const result = await createSingleInvoice(req.body, getMeta(req), getActor(req));
    res.status(201).json(result);
  },
);

financeRouter.post(
  '/invoices/bulk',
  requirePermission('finance.invoices.manage'),
  validate({ body: generateBulkInvoicesSchema }),
  async (req, res) => {
    const result = await generateBulkClassInvoices(req.body, getMeta(req), getActor(req));
    res.status(201).json(result);
  },
);

financeRouter.get('/invoices/:id', requirePermission('finance.read'), async (req, res) => {
  const { id } = parseWithZod(uuidParamsSchema, req.params);
  const invoice = await getInvoiceDetail(id, {
    id: req.auth!.user.id,
    role: req.auth!.user.role,
  });
  res.status(200).json({ invoice });
});

financeRouter.post(
  '/invoices/:id/waivers',
  requirePermission('finance.waivers.manage'),
  validate({ body: applyWaiverSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const result = await applyFeeWaiver(id, req.body, getMeta(req));
    res.status(result.approvalRequired ? 202 : 201).json(result);
  },
);

financeRouter.post(
  '/invoices/:id/cancel',
  requirePermission('finance.invoices.manage'),
  validate({ body: cancelInvoiceSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    await cancelInvoice(id, req.body.reason, getMeta(req), getActor(req));
    res.status(200).json({ success: true });
  },
);

// Student outstanding invoices (ownership-scoped for student/parent)
financeRouter.get(
  '/students/:studentId/outstanding-invoices',
  requirePermission('finance.read'),
  async (req, res) => {
    const { studentId } = parseWithZod(studentIdParamsSchema, req.params);
    const result = await getStudentOutstandingInvoices(studentId, {
      id: req.auth!.user.id,
      role: req.auth!.user.role,
    });
    res.status(200).json(result);
  },
);

// Payments, multi-invoice allocations & maker/checker reversals
financeRouter.get('/payments', requirePermission('finance.read'), async (req, res) => {
  const filters = parseWithZod(listPaymentsQuerySchema, req.query);
  const result = await listPayments(filters, {
    id: req.auth!.user.id,
    role: req.auth!.user.role,
  });
  res.status(200).json(result);
});

financeRouter.post(
  '/payments/collect',
  requirePermission('finance.payments.record'),
  validate({ body: collectPaymentSchema }),
  async (req, res) => {
    const result = await collectPayment(req.body, getActor(req), getMeta(req));
    res.status(result.alreadyExisted ? 200 : 201).json(result);
  },
);

financeRouter.post(
  '/payments',
  requirePermission('finance.payments.record'),
  validate({ body: recordPaymentSchema }),
  async (req, res) => {
    const result = await recordFeePayment(req.body, getMeta(req), getActor(req));
    res.status(201).json(result);
  },
);

financeRouter.get('/payments/:id', requirePermission('finance.read'), async (req, res) => {
  const { id } = parseWithZod(uuidParamsSchema, req.params);
  const result = await getPaymentDetail(id, {
    id: req.auth!.user.id,
    role: req.auth!.user.role,
  });
  res.status(200).json(result);
});

financeRouter.post(
  '/payments/:id/confirm',
  requirePermission('finance.payments.record'),
  validate({ body: confirmPaymentSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const result = await confirmPayment(id);
    res.status(200).json(result);
  },
);

financeRouter.get('/payments/:id/balance-summary', requirePermission('finance.read'), async (req, res) => {
  const { id } = parseWithZod(uuidParamsSchema, req.params);
  const summary = await getPaymentBalanceSummary(id, {
    id: req.auth!.user.id,
    role: req.auth!.user.role,
  });
  res.status(200).json(summary);
});

financeRouter.get('/payments/:id/allocations', requirePermission('finance.read'), async (req, res) => {
  const { id } = parseWithZod(uuidParamsSchema, req.params);
  const result = await listPaymentAllocations(id, {
    id: req.auth!.user.id,
    role: req.auth!.user.role,
  });
  res.status(200).json(result);
});

financeRouter.post(
  '/payments/:id/allocations',
  requirePermission('finance.payments.record'),
  validate({ body: createPaymentAllocationSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const result = await createPaymentAllocation(id, req.body, getActor(req), getMeta(req));
    res.status(result.alreadyExisted ? 200 : 201).json(result);
  },
);

// Legacy reversal endpoint converted to strict maker/checker approval request (NO direct execution).
financeRouter.post(
  '/payments/:id/reverse',
  validate({ body: reversePaymentSchema }),
  async (req, res) => {
    requirePaymentReversalRequestPermission(req);
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const result = await requestPaymentReversal(id, { reason: req.body.reason }, getMeta(req));
    res.status(202).json(result);
  },
);

financeRouter.post(
  '/payments/:id/reversal-requests',
  validate({ body: reversePaymentSchema }),
  async (req, res) => {
    requirePaymentReversalRequestPermission(req);
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const result = await requestPaymentReversal(id, { reason: req.body.reason }, getMeta(req));
    res.status(202).json(result);
  },
);

financeRouter.get('/allocations', requirePermission('finance.read'), async (req, res) => {
  requireStaffAllocationRead(req);
  const filters = parseWithZod(listAllocationsQuerySchema, req.query);
  const result = await listAllocations(filters);
  res.status(200).json(result);
});

financeRouter.get('/allocations/:id', requirePermission('finance.read'), async (req, res) => {
  const { id } = parseWithZod(uuidParamsSchema, req.params);
  const result = await getAllocationDetail(id, {
    id: req.auth!.user.id,
    role: req.auth!.user.role,
  });
  res.status(200).json(result);
});

// Stage 6C Part 4: Dual Receipts, Immutable Snapshots & Print/Reprint Management
financeRouter.get('/receipts', requirePermission('finance.read'), async (req, res) => {
  const filters = parseWithZod(listReceiptsQuerySchema, req.query);
  const result = await listReceipts(filters, getActor(req));
  res.status(200).json(result);
});

financeRouter.get('/receipts/:id', requirePermission('finance.read'), async (req, res) => {
  const { id } = parseWithZod(uuidParamsSchema, req.params);
  const result = await getReceiptDetail(id, getActor(req));
  res.status(200).json(result);
});

financeRouter.get('/receipts/:id/print-logs', requirePermission('finance.read'), async (req, res) => {
  const { id } = parseWithZod(uuidParamsSchema, req.params);
  const result = await getReceiptPrintHistory(id, getActor(req));
  res.status(200).json(result);
});

financeRouter.post(
  '/receipts/:id/print',
  requirePermission('finance.read'),
  validate({ body: printReceiptSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const result = await recordReceiptPrint(id, { mode: 'original' }, getActor(req), getMeta(req));
    res.status(201).json(result);
  },
);

financeRouter.post(
  '/receipts/:id/reprint',
  requirePermission('finance.read'),
  validate({ body: reprintReceiptSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const result = await recordReceiptPrint(
      id,
      { mode: 'reprint', reason: req.body.reason },
      getActor(req),
      getMeta(req),
    );
    res.status(201).json(result);
  },
);

financeRouter.get('/payments/:id/receipts', requirePermission('finance.read'), async (req, res) => {
  const { id } = parseWithZod(uuidParamsSchema, req.params);
  const result = await listPaymentReceipts(id, getActor(req));
  res.status(200).json(result);
});

financeRouter.get(
  '/payments/:id/receipts/institutional',
  requirePermission('finance.read'),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const result = await getInstitutionalReceiptForPayment(id, getActor(req));
    res.status(200).json(result);
  },
);

financeRouter.get(
  '/students/:studentId/receipts',
  requirePermission('finance.read'),
  async (req, res) => {
    const { studentId } = parseWithZod(studentIdParamsSchema, req.params);
    const result = await listStudentReceipts(studentId, getActor(req));
    res.status(200).json(result);
  },
);

// Mount Stage 6C Part 5 Wallet, Refunds & Maker/Checker Reversal endpoints.
financeRouter.use(financeWalletRefundRouter);

// Mount Stage 6D Part 3 Account Transfers, Expense Categories, Vouchers & Attachments endpoints.
financeRouter.use(financeTransferExpenseRouter);

// Mount Stage 6E Part 3 Financial Reconciliation endpoints.
financeRouter.use(financeReconciliationRouter);
financeRouter.use(financeReportsRouter);

// Mount Stage 6F Part 1 CSV Payment Import endpoints.
financeRouter.use(financePaymentImportsRouter);

// Mount Stage 6G Part 1 Legacy Financial Cutover Foundation endpoints (preview & approval only; execution disabled).
financeRouter.use(financeLegacyCutoverRouter);

// Mount Stage 6B accounting foundation endpoints (Chart of Accounts, GL, Fiscal Periods, Financial Accounts, Approvals).
financeRouter.use(financeAccountingRouter);
