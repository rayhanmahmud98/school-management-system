import { Router, type Request } from 'express';
import { uuidParamsSchema } from '../../shared/schemas/admin.ts';
import {
  applyWaiverSchema,
  cancelInvoiceSchema,
  createFeeCategorySchema,
  createFeeStructureSchema,
  createSingleInvoiceSchema,
  generateBulkInvoicesSchema,
  listInvoicesQuerySchema,
  recordPaymentSchema,
  reversePaymentSchema,
} from '../../shared/schemas/finance.ts';
import { requireAuth, requirePermission } from '../middleware/auth.ts';
import { parseWithZod, validate } from '../middleware/validate.ts';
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
  reverseFeePayment,
} from '../repositories/financeRepository.ts';

export const financeRouter = Router();

financeRouter.use(requireAuth);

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

// Fee categories & structures
financeRouter.get('/categories', requirePermission('finance.read'), async (_req, res) => {
  const items = await listFeeCategories();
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

financeRouter.get('/structures', requirePermission('finance.read'), async (req, res) => {
  const academicYearId =
    typeof req.query.academicYearId === 'string' && req.query.academicYearId.length > 0
      ? req.query.academicYearId
      : undefined;
  const items = await listFeeStructures(academicYearId);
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
    const result = await createSingleInvoice(req.body, getMeta(req));
    res.status(201).json(result);
  },
);

financeRouter.post(
  '/invoices/bulk',
  requirePermission('finance.invoices.manage'),
  validate({ body: generateBulkInvoicesSchema }),
  async (req, res) => {
    const result = await generateBulkClassInvoices(req.body, getMeta(req));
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
    res.status(201).json(result);
  },
);

financeRouter.post(
  '/invoices/:id/cancel',
  requirePermission('finance.invoices.manage'),
  validate({ body: cancelInvoiceSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    await cancelInvoice(id, req.body.reason, getMeta(req));
    res.status(200).json({ success: true });
  },
);

// Payments & reversals
financeRouter.post(
  '/payments',
  requirePermission('finance.payments.record'),
  validate({ body: recordPaymentSchema }),
  async (req, res) => {
    const result = await recordFeePayment(req.body, getMeta(req));
    res.status(201).json(result);
  },
);

financeRouter.post(
  '/payments/:id/reverse',
  requirePermission('finance.payments.refund'),
  validate({ body: reversePaymentSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    await reverseFeePayment(id, req.body.reason, getMeta(req));
    res.status(200).json({ success: true });
  },
);
