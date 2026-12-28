import { Router, type Request } from 'express';
import { z } from 'zod';
import { uuidParamsSchema } from '../../shared/schemas/admin.ts';
import {
  applyWalletToInvoiceSchema,
  createRefundRequestSchema,
  decideRefundSchema,
  executeRefundSchema,
  freezeWalletSchema,
  listRefundsQuerySchema,
  rejectRefundSchema,
  requestWalletAdjustmentSchema,
  requestWalletTxReversalSchema,
  unfreezeWalletSchema,
} from '../../shared/schemas/finance.ts';
import { AppError } from '../lib/errors.ts';
import { hasPart5Permission, type FinancePart5Action } from '../lib/financeWalletRefund.ts';
import { requireAuth } from '../middleware/auth.ts';
import { parseWithZod, validate } from '../middleware/validate.ts';
import {
  decideApprovalRequest,
  type ActorAuthContext,
} from '../repositories/accountingRepository.ts';
import {
  approveRefundById,
  createRefundRequest,
  executeApprovedRefund,
  getPaymentRefundDisposition,
  getRefundDetail,
  listRefunds,
  listStudentRefunds,
  rejectRefundById,
} from '../services/financeRefundService.ts';
import {
  applyWalletToInvoice,
  freezeStudentWallet,
  getStudentWallet,
  listWalletTransactions,
  requestWalletAdjustment,
  requestWalletTransactionReversal,
  unfreezeStudentWallet,
} from '../services/financeWalletService.ts';

export const financeWalletRefundRouter = Router();

financeWalletRefundRouter.use(requireAuth);

const studentIdParamsSchema = z.object({
  studentId: z.string().uuid('Invalid student ID.'),
});

const studentTxParamsSchema = z.object({
  studentId: z.string().uuid('Invalid student ID.'),
  txId: z.string().uuid('Invalid wallet transaction ID.'),
});

const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

function getActor(req: Request): ActorAuthContext {
  return {
    userId: req.auth!.user.id,
    role: req.auth!.user.role,
    permissions: req.auth!.user.permissions,
  };
}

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

function requirePart5(req: Request, action: FinancePart5Action): void {
  const { role, permissions } = req.auth!.user;
  if (!hasPart5Permission(role, permissions, action)) {
    throw new AppError(403, 'FORBIDDEN', `You do not have permission for ${action}.`);
  }
}

// =============================================================================
// STUDENT CREDIT WALLET ENDPOINTS
// =============================================================================

financeWalletRefundRouter.get('/students/:studentId/wallet', async (req, res) => {
  requirePart5(req, 'wallet.read');
  const { studentId } = parseWithZod(studentIdParamsSchema, req.params);
  const result = await getStudentWallet(studentId, getActor(req));
  res.status(200).json(result);
});

financeWalletRefundRouter.get('/students/:studentId/wallet/transactions', async (req, res) => {
  requirePart5(req, 'wallet.read');
  const { studentId } = parseWithZod(studentIdParamsSchema, req.params);
  const pagination = parseWithZod(paginationQuerySchema, req.query);
  const result = await listWalletTransactions(studentId, pagination, getActor(req));
  res.status(200).json(result);
});

financeWalletRefundRouter.post(
  '/students/:studentId/wallet/freeze',
  validate({ body: freezeWalletSchema }),
  async (req, res) => {
    requirePart5(req, 'wallet.freeze');
    const { studentId } = parseWithZod(studentIdParamsSchema, req.params);
    const result = await freezeStudentWallet(studentId, req.body.reason, getMeta(req));
    res.status(200).json(result);
  },
);

financeWalletRefundRouter.post(
  '/students/:studentId/wallet/unfreeze',
  validate({ body: unfreezeWalletSchema }),
  async (req, res) => {
    requirePart5(req, 'wallet.freeze');
    const { studentId } = parseWithZod(studentIdParamsSchema, req.params);
    const result = await unfreezeStudentWallet(studentId, req.body.reason, getMeta(req));
    res.status(200).json(result);
  },
);

financeWalletRefundRouter.post(
  '/students/:studentId/wallet/apply',
  validate({ body: applyWalletToInvoiceSchema }),
  async (req, res) => {
    requirePart5(req, 'wallet.apply');
    const { studentId } = parseWithZod(studentIdParamsSchema, req.params);
    const result = await applyWalletToInvoice(studentId, req.body, getActor(req), getMeta(req));
    res.status(result.alreadyExisted ? 200 : 201).json(result);
  },
);

financeWalletRefundRouter.post(
  '/students/:studentId/wallet/adjustments',
  validate({ body: requestWalletAdjustmentSchema }),
  async (req, res) => {
    requirePart5(req, 'wallet.adjust.request');
    const { studentId } = parseWithZod(studentIdParamsSchema, req.params);
    const result = await requestWalletAdjustment(studentId, req.body, getMeta(req));
    res.status(202).json(result);
  },
);

financeWalletRefundRouter.post(
  '/students/:studentId/wallet/transactions/:txId/reverse',
  validate({ body: requestWalletTxReversalSchema }),
  async (req, res) => {
    requirePart5(req, 'wallet.adjust.request');
    const { studentId, txId } = parseWithZod(studentTxParamsSchema, req.params);
    const result = await requestWalletTransactionReversal(studentId, txId, req.body, getMeta(req));
    res.status(202).json(result);
  },
);

// =============================================================================
// REFUND ENGINE ENDPOINTS (TWO-STEP APPROVAL + SEPARATE PAYOUT EXECUTION)
// =============================================================================

financeWalletRefundRouter.get('/payments/:id/refund-disposition', async (req, res) => {
  requirePart5(req, 'wallet.read');
  const { id } = parseWithZod(uuidParamsSchema, req.params);
  const result = await getPaymentRefundDisposition(id, getActor(req));
  res.status(200).json(result);
});

financeWalletRefundRouter.get('/refunds', async (req, res) => {
  requirePart5(req, 'wallet.read');
  const filters = parseWithZod(listRefundsQuerySchema, req.query);
  const result = await listRefunds(filters, getActor(req));
  res.status(200).json(result);
});

financeWalletRefundRouter.get('/students/:studentId/refunds', async (req, res) => {
  requirePart5(req, 'wallet.read');
  const { studentId } = parseWithZod(studentIdParamsSchema, req.params);
  const result = await listStudentRefunds(studentId, getActor(req));
  res.status(200).json(result);
});

financeWalletRefundRouter.get('/refunds/:id', async (req, res) => {
  requirePart5(req, 'wallet.read');
  const { id } = parseWithZod(uuidParamsSchema, req.params);
  const result = await getRefundDetail(id, getActor(req));
  res.status(200).json(result);
});

financeWalletRefundRouter.post(
  '/refunds',
  validate({ body: createRefundRequestSchema }),
  async (req, res) => {
    const action: FinancePart5Action =
      req.body.sourceType === 'wallet_credit' ? 'wallet.refund.request' : 'finance.refund.request';
    requirePart5(req, action);
    const result = await createRefundRequest(req.body, getMeta(req));
    res.status(result.alreadyExisted ? 200 : 202).json(result);
  },
);

financeWalletRefundRouter.post(
  '/refunds/:id/approve',
  validate({ body: decideRefundSchema }),
  async (req, res) => {
    requirePart5(req, 'finance.refund.approve');
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const result = await approveRefundById(id, req.body.reason ?? null, getActor(req), getMeta(req));
    res.status(200).json(result);
  },
);

financeWalletRefundRouter.post(
  '/refunds/:id/reject',
  validate({ body: rejectRefundSchema }),
  async (req, res) => {
    requirePart5(req, 'finance.refund.approve');
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const result = await rejectRefundById(id, req.body.reason, getActor(req), getMeta(req));
    res.status(200).json(result);
  },
);

financeWalletRefundRouter.post(
  '/refunds/:id/execute',
  validate({ body: executeRefundSchema }),
  async (req, res) => {
    requirePart5(req, 'finance.refund.execute');
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const result = await executeApprovedRefund(id, req.body, getActor(req), getMeta(req));
    res.status(200).json(result);
  },
);

// =============================================================================
// PAYMENT REVERSAL MAKER/CHECKER ENDPOINTS (NO DIRECT BYPASS)
// =============================================================================

financeWalletRefundRouter.post(
  '/payment-reversals/:id/approve',
  validate({ body: decideRefundSchema }),
  async (req, res) => {
    requirePart5(req, 'finance.payment.reverse.approve');
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const result = await decideApprovalRequest(
      id,
      { action: 'approve', reason: req.body.reason ?? null },
      getActor(req),
      getMeta(req),
    );
    res.status(200).json(result);
  },
);

financeWalletRefundRouter.post(
  '/payment-reversals/:id/reject',
  validate({ body: rejectRefundSchema }),
  async (req, res) => {
    requirePart5(req, 'finance.payment.reverse.approve');
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const result = await decideApprovalRequest(
      id,
      { action: 'reject', reason: req.body.reason },
      getActor(req),
      getMeta(req),
    );
    res.status(200).json(result);
  },
);

financeWalletRefundRouter.post(
  '/payment-reversals/:id/execute',
  validate({ body: decideRefundSchema }),
  async (req, res) => {
    requirePart5(req, 'finance.payment.reverse.execute');
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const result = await decideApprovalRequest(
      id,
      { action: 'approve', reason: req.body.reason ?? null },
      getActor(req),
      getMeta(req),
    );
    res.status(200).json(result);
  },
);
