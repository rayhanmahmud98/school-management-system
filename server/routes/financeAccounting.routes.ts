import { Router, type Request } from 'express';
import { uuidParamsSchema } from '../../shared/schemas/admin.ts';
import {
  cancelApprovalRequestSchema,
  createApprovalRequestSchema,
  createFinancialAccountSchema,
  createFiscalPeriodSchema,
  createJournalEntrySchema,
  createLedgerAccountSchema,
  decideApprovalRequestSchema,
  generateFiscalYearSchema,
  listAccountTransactionsQuerySchema,
  listApprovalsQuerySchema,
  listJournalsQuerySchema,
  listLedgerAccountsQuerySchema,
  requestJournalReversalSchema,
  trialBalanceQuerySchema,
  updateFinancialAccountSchema,
  updateFiscalPeriodStatusSchema,
  updateLedgerAccountSchema,
} from '../../shared/schemas/finance.ts';
import { AppError } from '../lib/errors.ts';
import { requirePermission } from '../middleware/auth.ts';
import { parseWithZod, validate } from '../middleware/validate.ts';
import {
  cancelApprovalRequest,
  createApprovalRequest,
  createFinancialAccount,
  createFiscalPeriod,
  createLedgerAccount,
  createManualJournalEntry,
  decideApprovalRequest,
  generateFiscalYear,
  getAccountingOverview,
  getApprovalRequestDetail,
  getFinancialAccountStatement,
  getJournalEntryDetail,
  getTrialBalance,
  listApprovalRequests,
  listFinancialAccounts,
  listFiscalPeriods,
  listJournalEntries,
  listLedgerAccounts,
  requestJournalReversal,
  updateFinancialAccount,
  updateFiscalPeriodStatus,
  updateLedgerAccount,
  type ActorAuthContext,
} from '../repositories/accountingRepository.ts';

export const financeAccountingRouter = Router();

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

function getActor(req: Request): ActorAuthContext {
  return {
    userId: req.auth!.user.id,
    role: req.auth!.user.role,
    permissions: req.auth!.user.permissions,
  };
}

function requireApprovalQueueAccess(req: Request): void {
  const { role, permissions } = req.auth!.user;
  if (role === 'student' || role === 'parent') {
    throw new AppError(403, 'FORBIDDEN', 'You do not have permission to view finance approval requests.');
  }
  const allowed =
    role === 'admin' ||
    permissions.includes('finance.approvals.request') ||
    permissions.includes('finance.approvals.decide') ||
    permissions.includes('finance.reports.read');
  if (!allowed) {
    throw new AppError(403, 'FORBIDDEN', 'You do not have permission to view finance approval requests.');
  }
}

// Reject student/parent access unconditionally across internal accounting routes.
financeAccountingRouter.use((req, _res, next) => {
  if (!req.auth) {
    next(new AppError(401, 'UNAUTHENTICATED', 'Sign in is required to access this resource.'));
    return;
  }
  if (req.auth.user.role === 'student' || req.auth.user.role === 'parent') {
    next(new AppError(403, 'FORBIDDEN', 'Internal accounting records are not accessible to student or parent accounts.'));
    return;
  }
  next();
});

// ---- Overview (segregated Legacy Sub-Ledger vs New GL) ----
financeAccountingRouter.get('/accounting/overview', requirePermission('finance.reports.read'), async (_req, res) => {
  const overview = await getAccountingOverview();
  res.status(200).json(overview);
});

// ---- Chart of Accounts ----
financeAccountingRouter.get('/ledger/accounts', requirePermission('finance.reports.read'), async (req, res) => {
  const filters = parseWithZod(listLedgerAccountsQuerySchema, req.query);
  const items = await listLedgerAccounts(filters);
  res.status(200).json({ items });
});

financeAccountingRouter.post(
  '/ledger/accounts',
  requirePermission('finance.settings.manage'),
  validate({ body: createLedgerAccountSchema }),
  async (req, res) => {
    const id = await createLedgerAccount(req.body, getMeta(req));
    res.status(201).json({ id });
  },
);

financeAccountingRouter.patch(
  '/ledger/accounts/:id',
  requirePermission('finance.settings.manage'),
  validate({ body: updateLedgerAccountSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    await updateLedgerAccount(id, req.body, getMeta(req));
    res.status(200).json({ success: true });
  },
);

// ---- General Ledger Journals & Trial Balance ----
financeAccountingRouter.get('/ledger/journals', requirePermission('finance.reports.read'), async (req, res) => {
  const filters = parseWithZod(listJournalsQuerySchema, req.query);
  const result = await listJournalEntries(filters);
  res.status(200).json(result);
});

financeAccountingRouter.get('/ledger/journals/:id', requirePermission('finance.reports.read'), async (req, res) => {
  const { id } = parseWithZod(uuidParamsSchema, req.params);
  const journal = await getJournalEntryDetail(id);
  res.status(200).json({ journal });
});

financeAccountingRouter.post(
  '/ledger/journals',
  requirePermission('finance.settings.manage'),
  validate({ body: createJournalEntrySchema }),
  async (req, res) => {
    const result = await createManualJournalEntry(req.body, getActor(req), getMeta(req));
    res.status(result.alreadyExisted ? 200 : 201).json(result);
  },
);

financeAccountingRouter.post(
  '/ledger/journals/:id/reversal-requests',
  requirePermission('finance.approvals.request'),
  validate({ body: requestJournalReversalSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const result = await requestJournalReversal(id, req.body, getMeta(req));
    res.status(201).json(result);
  },
);

financeAccountingRouter.get('/ledger/trial-balance', requirePermission('finance.reports.read'), async (req, res) => {
  const filters = parseWithZod(trialBalanceQuerySchema, req.query);
  const trialBalance = await getTrialBalance(filters);
  res.status(200).json(trialBalance);
});

// ---- Fiscal Periods ----
financeAccountingRouter.get('/periods', requirePermission('finance.reports.read'), async (_req, res) => {
  const items = await listFiscalPeriods();
  res.status(200).json({ items });
});

financeAccountingRouter.post(
  '/periods/generate-year',
  requirePermission('finance.periods.manage'),
  validate({ body: generateFiscalYearSchema }),
  async (req, res) => {
    const result = await generateFiscalYear(req.body, getMeta(req));
    res.status(201).json(result);
  },
);

financeAccountingRouter.post(
  '/periods',
  requirePermission('finance.periods.manage'),
  validate({ body: createFiscalPeriodSchema }),
  async (req, res) => {
    const id = await createFiscalPeriod(req.body, getMeta(req));
    res.status(201).json({ id });
  },
);

financeAccountingRouter.patch(
  '/periods/:id/status',
  requirePermission('finance.periods.manage'),
  validate({ body: updateFiscalPeriodStatusSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const result = await updateFiscalPeriodStatus(id, req.body, getMeta(req));
    res.status(result.approvalRequired ? 202 : 200).json(result);
  },
);

// ---- Financial Accounts (Cash / Bank / MFS) ----
financeAccountingRouter.get('/accounts', requirePermission('finance.accounts.read'), async (_req, res) => {
  const items = await listFinancialAccounts();
  res.status(200).json({ items });
});

financeAccountingRouter.post(
  '/accounts',
  requirePermission('finance.accounts.manage'),
  validate({ body: createFinancialAccountSchema }),
  async (req, res) => {
    const result = await createFinancialAccount(req.body, getActor(req), getMeta(req));
    res.status(201).json(result);
  },
);

financeAccountingRouter.patch(
  '/accounts/:id',
  requirePermission('finance.accounts.manage'),
  validate({ body: updateFinancialAccountSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    await updateFinancialAccount(id, req.body, getMeta(req));
    res.status(200).json({ success: true });
  },
);

financeAccountingRouter.get('/accounts/:id/transactions', requirePermission('finance.accounts.read'), async (req, res) => {
  const { id } = parseWithZod(uuidParamsSchema, req.params);
  const filters = parseWithZod(listAccountTransactionsQuerySchema, req.query);
  const statement = await getFinancialAccountStatement(id, filters);
  res.status(200).json(statement);
});

// ---- Maker/Checker Approval Queue ----
financeAccountingRouter.get('/approvals', async (req, res) => {
  requireApprovalQueueAccess(req);
  const filters = parseWithZod(listApprovalsQuerySchema, req.query);
  const result = await listApprovalRequests(filters);
  res.status(200).json(result);
});

financeAccountingRouter.get('/approvals/:id', async (req, res) => {
  requireApprovalQueueAccess(req);
  const { id } = parseWithZod(uuidParamsSchema, req.params);
  const request = await getApprovalRequestDetail(id);
  res.status(200).json({ request });
});

financeAccountingRouter.post(
  '/approvals',
  requirePermission('finance.approvals.request'),
  validate({ body: createApprovalRequestSchema }),
  async (req, res) => {
    const result = await createApprovalRequest(req.body, getMeta(req));
    res.status(201).json(result);
  },
);

financeAccountingRouter.post(
  '/approvals/:id/decide',
  requirePermission('finance.approvals.decide'),
  validate({ body: decideApprovalRequestSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const result = await decideApprovalRequest(id, req.body, getActor(req), getMeta(req));
    res.status(200).json(result);
  },
);

financeAccountingRouter.post(
  '/approvals/:id/cancel',
  requirePermission('finance.approvals.request'),
  validate({ body: cancelApprovalRequestSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    await cancelApprovalRequest(id, req.body.reason ?? null, getActor(req), getMeta(req));
    res.status(200).json({ success: true });
  },
);
