import express, { Router, type Request } from 'express';
import { z } from 'zod';
import { uuidParamsSchema } from '../../shared/schemas/admin.ts';
import {
  cancelExpenseVoucherSchema,
  cancelTransferSchema,
  createAccountTransferSchema,
  createExpenseCategorySchema,
  createExpenseVoucherSchema,
  listAccountTransfersQuerySchema,
  listExpenseCategoriesQuerySchema,
  listExpenseVouchersQuerySchema,
  payExpenseVoucherSchema,
  requestExpenseReversalSchema,
  requestTransferReversalSchema,
  submitExpenseVoucherSchema,
  updateExpenseCategorySchema,
  updateExpenseVoucherSchema,
  uploadExpenseAttachmentSchema,
} from '../../shared/schemas/finance.ts';
import { AppError } from '../lib/errors.ts';
import { hasStage6dPermission, type Stage6dPermission } from '../lib/financeTransfersExpenses.ts';
import { sanitizeDownloadFilename } from '../lib/uploadValidation.ts';
import { parseWithZod, validate } from '../middleware/validate.ts';
import {
  decideApprovalRequest,
  type ActorAuthContext,
} from '../repositories/accountingRepository.ts';
import {
  archiveExpenseAttachment,
  cancelExpenseVoucher,
  createExpenseCategory,
  createExpenseVoucherDraft,
  downloadExpenseAttachment,
  getExpenseVoucherDetail,
  listExpenseCategories,
  listExpenseVouchers,
  payExpenseVoucher,
  requestExpenseReversal,
  submitExpenseVoucher,
  updateExpenseCategory,
  updateExpenseVoucherDraft,
  uploadExpenseAttachment,
} from '../services/financeExpenseService.ts';
import {
  cancelAccountTransfer,
  createAccountTransfer,
  getAccountTransferDetail,
  listAccountTransfers,
  requestTransferReversal,
} from '../services/financeTransferService.ts';

export const financeTransferExpenseRouter = Router();

// Route-scoped 12 MB JSON parser solely for base64-encoded expense attachments (8 MB raw ≈ 10.67 MB base64).
const attachmentJsonParser = express.json({ limit: '12mb' });

const attachmentParamsSchema = z.object({
  id: z.string().uuid('Invalid expense voucher ID.'),
  attachmentId: z.string().uuid('Invalid attachment ID.'),
});

const decisionReasonSchema = z.object({
  reason: z.string().trim().max(400).optional().nullable(),
});

const rejectReasonSchema = z.object({
  reason: z.string().trim().min(3, 'A rejection reason of at least 3 characters is required.').max(400),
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

function getActor(req: Request): ActorAuthContext {
  return {
    userId: req.auth!.user.id,
    role: req.auth!.user.role,
    permissions: req.auth!.user.permissions,
  };
}

function requireStage6dPermission(permission: Stage6dPermission) {
  return (req: Request, _res: unknown, next: (err?: unknown) => void) => {
    if (!req.auth) {
      next(new AppError(401, 'UNAUTHENTICATED', 'Sign in is required to access this resource.'));
      return;
    }
    const { role, permissions } = req.auth.user;
    if (!hasStage6dPermission(role, permissions, permission)) {
      next(new AppError(403, 'FORBIDDEN', 'You do not have permission to perform this finance action.'));
      return;
    }
    next();
  };
}

// Block student and parent access unconditionally across all Stage 6D internal treasury/expense endpoints.
financeTransferExpenseRouter.use(['/transfers', '/expenses'], (req, _res, next) => {
  if (!req.auth) {
    next(new AppError(401, 'UNAUTHENTICATED', 'Sign in is required to access this resource.'));
    return;
  }
  if (req.auth.user.role === 'student' || req.auth.user.role === 'parent') {
    next(
      new AppError(
        403,
        'FORBIDDEN',
        'Internal account transfers and expenses are not accessible to student or parent accounts.',
      ),
    );
    return;
  }
  next();
});

// =============================================================================
// 1. ACCOUNT TRANSFERS
// =============================================================================

financeTransferExpenseRouter.get(
  '/transfers',
  requireStage6dPermission('finance.transfers.read'),
  async (req, res) => {
    const filters = parseWithZod(listAccountTransfersQuerySchema, req.query);
    const result = await listAccountTransfers(filters);
    res.status(200).json(result);
  },
);

financeTransferExpenseRouter.get(
  '/transfers/:id',
  requireStage6dPermission('finance.transfers.read'),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const transfer = await getAccountTransferDetail(id);
    res.status(200).json({ transfer });
  },
);

financeTransferExpenseRouter.post(
  '/transfers',
  requireStage6dPermission('finance.transfers.create'),
  validate({ body: createAccountTransferSchema }),
  async (req, res) => {
    const result = await createAccountTransfer(req.body, getMeta(req));
    res.status(result.alreadyExisted ? 200 : 201).json(result);
  },
);

financeTransferExpenseRouter.post(
  '/transfers/:id/approve',
  requireStage6dPermission('finance.transfers.approve'),
  validate({ body: decisionReasonSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const transfer = await getAccountTransferDetail(id);
    const result = await decideApprovalRequest(
      transfer.approvalRequestId,
      { action: 'approve', reason: req.body.reason ?? null },
      getActor(req),
      getMeta(req),
    );
    res.status(200).json(result);
  },
);

financeTransferExpenseRouter.post(
  '/transfers/:id/reject',
  requireStage6dPermission('finance.transfers.approve'),
  validate({ body: rejectReasonSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const transfer = await getAccountTransferDetail(id);
    const result = await decideApprovalRequest(
      transfer.approvalRequestId,
      { action: 'reject', reason: req.body.reason },
      getActor(req),
      getMeta(req),
    );
    res.status(200).json(result);
  },
);

financeTransferExpenseRouter.post(
  '/transfers/:id/cancel',
  requireStage6dPermission('finance.transfers.create'),
  validate({ body: cancelTransferSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    await cancelAccountTransfer(id, req.body.reason ?? null, getActor(req), getMeta(req));
    res.status(200).json({ success: true });
  },
);

financeTransferExpenseRouter.post(
  '/transfers/:id/reverse',
  requireStage6dPermission('finance.transfers.reverse'),
  validate({ body: requestTransferReversalSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const result = await requestTransferReversal(id, req.body, getMeta(req));
    res.status(202).json(result);
  },
);

// =============================================================================
// 2. EXPENSE CATEGORIES (must be registered BEFORE /expenses/:id)
// =============================================================================

financeTransferExpenseRouter.get(
  '/expenses/categories',
  requireStage6dPermission('finance.expenses.read'),
  async (req, res) => {
    const filters = parseWithZod(listExpenseCategoriesQuerySchema, req.query);
    const items = await listExpenseCategories(filters);
    res.status(200).json({ items });
  },
);

financeTransferExpenseRouter.post(
  '/expenses/categories',
  requireStage6dPermission('finance.expenses.categories.manage'),
  validate({ body: createExpenseCategorySchema }),
  async (req, res) => {
    const result = await createExpenseCategory(req.body, getMeta(req));
    res.status(201).json(result);
  },
);

financeTransferExpenseRouter.patch(
  '/expenses/categories/:id',
  requireStage6dPermission('finance.expenses.categories.manage'),
  validate({ body: updateExpenseCategorySchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    await updateExpenseCategory(id, req.body, getMeta(req));
    res.status(200).json({ success: true });
  },
);

// =============================================================================
// 3. EXPENSE VOUCHERS
// =============================================================================

financeTransferExpenseRouter.get(
  '/expenses',
  requireStage6dPermission('finance.expenses.read'),
  async (req, res) => {
    const filters = parseWithZod(listExpenseVouchersQuerySchema, req.query);
    const result = await listExpenseVouchers(filters);
    res.status(200).json(result);
  },
);

financeTransferExpenseRouter.post(
  '/expenses',
  requireStage6dPermission('finance.expenses.create'),
  validate({ body: createExpenseVoucherSchema }),
  async (req, res) => {
    const result = await createExpenseVoucherDraft(req.body, getMeta(req));
    res.status(result.alreadyExisted ? 200 : 201).json(result);
  },
);

financeTransferExpenseRouter.get(
  '/expenses/:id',
  requireStage6dPermission('finance.expenses.read'),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const voucher = await getExpenseVoucherDetail(id);
    res.status(200).json({ voucher });
  },
);

financeTransferExpenseRouter.patch(
  '/expenses/:id',
  requireStage6dPermission('finance.expenses.create'),
  validate({ body: updateExpenseVoucherSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    await updateExpenseVoucherDraft(id, req.body, getMeta(req));
    res.status(200).json({ success: true });
  },
);

financeTransferExpenseRouter.post(
  '/expenses/:id/submit',
  requireStage6dPermission('finance.expenses.create'),
  validate({ body: submitExpenseVoucherSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const result = await submitExpenseVoucher(id, req.body.reason ?? null, getMeta(req));
    res.status(202).json(result);
  },
);

financeTransferExpenseRouter.post(
  '/expenses/:id/approve',
  requireStage6dPermission('finance.expenses.approve'),
  validate({ body: decisionReasonSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const voucher = await getExpenseVoucherDetail(id);
    if (!voucher.approvalRequestId) {
      throw new AppError(409, 'VOUCHER_NO_APPROVAL_REQUEST', 'This expense voucher has not been submitted for approval.');
    }
    const result = await decideApprovalRequest(
      voucher.approvalRequestId,
      { action: 'approve', reason: req.body.reason ?? null },
      getActor(req),
      getMeta(req),
    );
    res.status(200).json(result);
  },
);

financeTransferExpenseRouter.post(
  '/expenses/:id/reject',
  requireStage6dPermission('finance.expenses.approve'),
  validate({ body: rejectReasonSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const voucher = await getExpenseVoucherDetail(id);
    if (!voucher.approvalRequestId) {
      throw new AppError(409, 'VOUCHER_NO_APPROVAL_REQUEST', 'This expense voucher has not been submitted for approval.');
    }
    const result = await decideApprovalRequest(
      voucher.approvalRequestId,
      { action: 'reject', reason: req.body.reason },
      getActor(req),
      getMeta(req),
    );
    res.status(200).json(result);
  },
);

financeTransferExpenseRouter.post(
  '/expenses/:id/pay',
  requireStage6dPermission('finance.expenses.pay'),
  validate({ body: payExpenseVoucherSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const result = await payExpenseVoucher(id, req.body, getActor(req), getMeta(req));
    res.status(200).json(result);
  },
);

financeTransferExpenseRouter.post(
  '/expenses/:id/cancel',
  requireStage6dPermission('finance.expenses.create'),
  validate({ body: cancelExpenseVoucherSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    await cancelExpenseVoucher(id, req.body.reason ?? null, getActor(req), getMeta(req));
    res.status(200).json({ success: true });
  },
);

financeTransferExpenseRouter.post(
  '/expenses/:id/reverse',
  requireStage6dPermission('finance.expenses.reverse'),
  validate({ body: requestExpenseReversalSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const result = await requestExpenseReversal(id, req.body, getMeta(req));
    res.status(202).json(result);
  },
);

// =============================================================================
// 4. EXPENSE ATTACHMENTS (8 MB max, route-scoped 12 MB JSON parser)
// =============================================================================

financeTransferExpenseRouter.post(
  '/expenses/:id/attachments',
  requireStage6dPermission('finance.expenses.attachments.manage'),
  attachmentJsonParser,
  validate({ body: uploadExpenseAttachmentSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const result = await uploadExpenseAttachment(id, req.body, getMeta(req));
    res.status(201).json(result);
  },
);

financeTransferExpenseRouter.get(
  '/expenses/:id/attachments/:attachmentId',
  requireStage6dPermission('finance.expenses.attachments.read'),
  async (req, res) => {
    const { id, attachmentId } = parseWithZod(attachmentParamsSchema, req.params);
    const att = await downloadExpenseAttachment(id, attachmentId);
    const safeName = sanitizeDownloadFilename(att.originalFilename);
    res.setHeader('Content-Type', att.mimeType);
    res.setHeader('Content-Length', String(att.fileSizeBytes));
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.status(200).send(att.contentBytes);
  },
);

financeTransferExpenseRouter.delete(
  '/expenses/:id/attachments/:attachmentId',
  requireStage6dPermission('finance.expenses.attachments.manage'),
  async (req, res) => {
    const { id, attachmentId } = parseWithZod(attachmentParamsSchema, req.params);
    await archiveExpenseAttachment(id, attachmentId, getMeta(req));
    res.status(200).json({ success: true });
  },
);
