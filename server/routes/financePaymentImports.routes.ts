import express, { Router, type Request } from 'express';
import { uuidParamsSchema } from '../../shared/schemas/admin.ts';
import {
  cancelPaymentImportBatchSchema,
  executePaymentImportSchema,
  listPaymentImportBatchesQuerySchema,
  listPaymentImportRowsQuerySchema,
  paymentImportRowParamsSchema,
  previewPaymentImportSchema,
} from '../../shared/schemas/finance.ts';
import { AppError } from '../lib/errors.ts';
import {
  hasStage6fImportPermission,
  type Stage6fImportPermission,
} from '../lib/paymentImportCsv.ts';
import { parseWithZod, validate } from '../middleware/validate.ts';
import type { ActorAuthContext } from '../repositories/accountingRepository.ts';
import {
  cancelPaymentImportBatch,
  executePaymentImportBatch,
  getPaymentImportBatchDetail,
  getPaymentImportBatchResults,
  getPaymentImportBatchRowDetail,
  listPaymentImportBatches,
  listPaymentImportBatchRows,
  previewPaymentImportBatch,
} from '../services/financePaymentImportService.ts';

export const financePaymentImportsRouter = Router();

// Route-scoped 4 MB JSON parser solely for base64-encoded CSV uploads (2 MB raw ≈ 2.67 MB base64).
const paymentImportPreviewJsonParser = express.json({ limit: '4mb' });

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

function requireImportPermission(permission: Stage6fImportPermission) {
  return (req: Request, _res: unknown, next: (err?: unknown) => void) => {
    const user = req.auth?.user;
    if (!user) {
      next(new AppError(401, 'UNAUTHENTICATED', 'Authentication required.'));
      return;
    }
    if (user.role === 'student' || user.role === 'parent') {
      next(
        new AppError(
          403,
          'FORBIDDEN',
          'Students and parents do not have access to payment import workflows.',
        ),
      );
      return;
    }
    if (!hasStage6fImportPermission(user.role, user.permissions, permission)) {
      next(
        new AppError(
          403,
          'FORBIDDEN',
          `Missing required permission: ${permission}.`,
        ),
      );
      return;
    }
    next();
  };
}

financePaymentImportsRouter.get(
  '/imports/payments/batches',
  requireImportPermission('finance.imports.read'),
  async (req, res) => {
    const filters = parseWithZod(listPaymentImportBatchesQuerySchema, req.query);
    const result = await listPaymentImportBatches(filters, getActor(req));
    res.status(200).json(result);
  },
);

financePaymentImportsRouter.get(
  '/imports/payments/batches/:id',
  requireImportPermission('finance.imports.read'),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const result = await getPaymentImportBatchDetail(id, getActor(req));
    res.status(200).json(result);
  },
);

financePaymentImportsRouter.get(
  '/imports/payments/batches/:id/rows',
  requireImportPermission('finance.imports.read'),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const filters = parseWithZod(listPaymentImportRowsQuerySchema, req.query);
    const result = await listPaymentImportBatchRows(id, filters, getActor(req));
    res.status(200).json(result);
  },
);

financePaymentImportsRouter.get(
  '/imports/payments/batches/:id/rows/:rowNumber',
  requireImportPermission('finance.imports.read'),
  async (req, res) => {
    const { id, rowNumber } = parseWithZod(paymentImportRowParamsSchema, req.params);
    const result = await getPaymentImportBatchRowDetail(id, rowNumber, getActor(req));
    res.status(200).json(result);
  },
);

financePaymentImportsRouter.get(
  '/imports/payments/batches/:id/results',
  requireImportPermission('finance.imports.read'),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const result = await getPaymentImportBatchResults(id, getActor(req));
    res.status(200).json(result);
  },
);

financePaymentImportsRouter.post(
  '/imports/payments/preview',
  paymentImportPreviewJsonParser,
  requireImportPermission('finance.imports.create'),
  validate({ body: previewPaymentImportSchema }),
  async (req, res) => {
    const result = await previewPaymentImportBatch(req.body, getActor(req), getMeta(req));
    res.status(result.alreadyExisted ? 200 : 201).json(result);
  },
);

financePaymentImportsRouter.post(
  '/imports/payments/batches/:id/execute',
  requireImportPermission('finance.imports.execute'),
  validate({ body: executePaymentImportSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const result = await executePaymentImportBatch(id, req.body, getActor(req), getMeta(req));
    res.status(200).json(result);
  },
);

financePaymentImportsRouter.post(
  '/imports/payments/batches/:id/cancel',
  requireImportPermission('finance.imports.create'),
  validate({ body: cancelPaymentImportBatchSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const result = await cancelPaymentImportBatch(id, req.body, getActor(req), getMeta(req));
    res.status(200).json(result);
  },
);
