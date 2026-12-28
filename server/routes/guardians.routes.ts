import { Router, type Request } from 'express';
import { uuidParamsSchema } from '../../shared/schemas/admin.ts';
import {
  guardianFieldsSchema,
  listGuardiansQuerySchema,
  updateGuardianSchema,
} from '../../shared/schemas/students.ts';
import { withTransaction } from '../db/pool.ts';
import { AppError } from '../lib/errors.ts';
import {
  assertCanAccessGuardian,
  buildGuardianScopePredicate,
  type AuthActor,
} from '../lib/ownershipScope.ts';
import { requireAuth, requirePermission } from '../middleware/auth.ts';
import { parseWithZod, validate } from '../middleware/validate.ts';
import {
  createGuardian,
  getGuardianById,
  listGuardians,
  updateGuardian,
} from '../repositories/guardianRepository.ts';
import { writeAuditLog } from '../repositories/userRepository.ts';

export const guardiansRouter = Router();

guardiansRouter.use(requireAuth);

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

function getActor(req: Request): AuthActor {
  return {
    userId: req.auth!.user.id,
    role: req.auth!.role,
    permissions: req.auth!.user.permissions,
  };
}

guardiansRouter.get('/', requirePermission('students.read'), async (req, res) => {
  const filters = parseWithZod(listGuardiansQuerySchema, req.query);
  const scope = buildGuardianScopePredicate(getActor(req), 1, 'g');
  const result = await listGuardians(filters, scope);
  res.status(200).json(result);
});

guardiansRouter.get('/:id', requirePermission('students.read'), async (req, res) => {
  const { id } = parseWithZod(uuidParamsSchema, req.params);
  await assertCanAccessGuardian(getActor(req), id);
  const record = await getGuardianById(id);
  if (!record) {
    throw new AppError(404, 'GUARDIAN_NOT_FOUND', 'Guardian record not found.');
  }
  res.status(200).json(record);
});

guardiansRouter.post(
  '/',
  requirePermission('students.manage_guardians'),
  validate({ body: guardianFieldsSchema }),
  async (req, res) => {
    const meta = getMeta(req);
    const guardian = await withTransaction(async (client) => {
      const created = await createGuardian(client, req.body, meta.actorUserId);
      await writeAuditLog(client, {
        actorUserId: meta.actorUserId,
        eventType: 'guardian_created',
        targetType: 'guardian',
        targetId: created.id,
        severity: 'info',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { fullName: created.fullName, phone: created.phone },
      });
      return created;
    });
    res.status(201).json({ guardian });
  },
);

guardiansRouter.patch(
  '/:id',
  requirePermission('students.manage_guardians'),
  validate({ body: updateGuardianSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const meta = getMeta(req);
    const guardian = await withTransaction(async (client) => {
      const updated = await updateGuardian(client, id, req.body);
      if (!updated) {
        throw new AppError(404, 'GUARDIAN_NOT_FOUND', 'Guardian record not found.');
      }
      await writeAuditLog(client, {
        actorUserId: meta.actorUserId,
        eventType: 'guardian_updated',
        targetType: 'guardian',
        targetId: id,
        severity: 'info',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { updatedFields: Object.keys(req.body as object) },
      });
      return updated;
    });
    res.status(200).json({ guardian });
  },
);
