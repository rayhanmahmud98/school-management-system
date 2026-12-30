import { Router, type Request } from 'express';
import { uuidParamsSchema } from '../../shared/schemas/admin.ts';
import {
  cancelCutoverBatchSchema,
  listCutoverBatchesQuerySchema,
  listCutoverRowsQuerySchema,
  previewLegacyCutoverSchema,
  submitCutoverApprovalSchema,
} from '../../shared/schemas/finance.ts';
import { AppError } from '../lib/errors.ts';
import {
  hasStage6gCutoverPermission,
  type Stage6gCutoverPermission,
} from '../lib/legacyCutover.ts';
import { parseWithZod, validate } from '../middleware/validate.ts';
import type { ActorAuthContext } from '../repositories/accountingRepository.ts';
import {
  cancelCutoverBatch,
  getCutoverBatchDetail,
  listCutoverBatches,
  listCutoverBatchRows,
  listOpeningBalances,
  previewLegacyCutover,
  submitCutoverForApproval,
} from '../services/financeLegacyCutoverService.ts';

export const financeLegacyCutoverRouter = Router();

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

function requireCutoverPermission(permission: Stage6gCutoverPermission) {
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
          'Students and parents cannot access legacy financial cutover operations.',
        ),
      );
      return;
    }
    if (!hasStage6gCutoverPermission(user.role, user.permissions, permission)) {
      next(new AppError(403, 'FORBIDDEN', `Missing required permission: ${permission}.`));
      return;
    }
    next();
  };
}

financeLegacyCutoverRouter.get(
  '/cutover/batches',
  requireCutoverPermission('finance.cutover.read'),
  async (req, res) => {
    const filters = parseWithZod(listCutoverBatchesQuerySchema, req.query);
    const result = await listCutoverBatches(filters, getActor(req));
    res.status(200).json(result);
  },
);

financeLegacyCutoverRouter.get(
  '/cutover/batches/:id',
  requireCutoverPermission('finance.cutover.read'),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const result = await getCutoverBatchDetail(id, getActor(req));
    res.status(200).json(result);
  },
);

financeLegacyCutoverRouter.get(
  '/cutover/batches/:id/rows',
  requireCutoverPermission('finance.cutover.read'),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const filters = parseWithZod(listCutoverRowsQuerySchema, req.query);
    const result = await listCutoverBatchRows(id, filters, getActor(req));
    res.status(200).json(result);
  },
);

financeLegacyCutoverRouter.get(
  '/cutover/opening-balances',
  requireCutoverPermission('finance.cutover.read'),
  async (req, res) => {
    const result = await listOpeningBalances(getActor(req));
    res.status(200).json(result);
  },
);

financeLegacyCutoverRouter.post(
  '/cutover/preview',
  requireCutoverPermission('finance.cutover.manage'),
  validate({ body: previewLegacyCutoverSchema }),
  async (req, res) => {
    const result = await previewLegacyCutover(req.body, getActor(req), getMeta(req));
    res.status(result.alreadyExisted ? 200 : 201).json(result);
  },
);

financeLegacyCutoverRouter.post(
  '/cutover/batches/:id/submit-approval',
  requireCutoverPermission('finance.cutover.manage'),
  validate({ body: submitCutoverApprovalSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const result = await submitCutoverForApproval(id, req.body, getActor(req), getMeta(req));
    res.status(202).json(result);
  },
);

financeLegacyCutoverRouter.post(
  '/cutover/batches/:id/cancel',
  requireCutoverPermission('finance.cutover.manage'),
  validate({ body: cancelCutoverBatchSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const result = await cancelCutoverBatch(id, req.body, getActor(req), getMeta(req));
    res.status(200).json(result);
  },
);
