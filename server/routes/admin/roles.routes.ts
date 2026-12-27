import { Router, type Request } from 'express';
import {
  roleCodeParamsSchema,
  updateRolePermissionsSchema,
} from '../../../shared/schemas/admin.ts';
import { withTransaction } from '../../db/pool.ts';
import { AppError } from '../../lib/errors.ts';
import { requireAuth, requirePermission } from '../../middleware/auth.ts';
import { parseWithZod, validate } from '../../middleware/validate.ts';
import {
  listPermissions,
  listRolesWithPermissions,
  replaceRolePermissions,
} from '../../repositories/rbacRepository.ts';
import { writeAuditLog } from '../../repositories/userRepository.ts';

export const adminRolesRouter = Router();

adminRolesRouter.use(requireAuth);

const LOCKED_ADMIN_PERMISSIONS = [
  'users.read',
  'users.create',
  'users.update',
  'users.deactivate',
  'users.reset_password',
  'roles.read',
  'roles.manage',
  'audit.read',
  'sessions.revoke_any',
];

function getClientMeta(req: Request): { ipAddress: string | null; userAgent: string | null } {
  const ip = typeof req.ip === 'string' && req.ip.trim() ? req.ip.trim().slice(0, 128) : null;
  const uaHeader = req.headers['user-agent'];
  const userAgent =
    typeof uaHeader === 'string' && uaHeader.trim() ? uaHeader.trim().slice(0, 512) : null;
  return { ipAddress: ip, userAgent };
}

adminRolesRouter.get('/roles', requirePermission('roles.read'), async (_req, res) => {
  const roles = await listRolesWithPermissions();
  res.status(200).json({ roles });
});

adminRolesRouter.get('/permissions', requirePermission('roles.read'), async (_req, res) => {
  const permissions = await listPermissions();
  res.status(200).json({ permissions });
});

adminRolesRouter.put(
  '/roles/:code/permissions',
  requirePermission('roles.manage'),
  validate({ body: updateRolePermissionsSchema }),
  async (req, res) => {
    const { code } = parseWithZod(roleCodeParamsSchema, req.params);
    const { permissionCodes } = req.body as { permissionCodes: string[] };

    if (req.auth!.role !== 'admin') {
      throw new AppError(
        403,
        'ADMIN_PRIVILEGE_REQUIRED',
        'Only an administrator can modify role permission grants.',
      );
    }

    if (code === 'admin') {
      const missingLocked = LOCKED_ADMIN_PERMISSIONS.filter(
        (permission) => !permissionCodes.includes(permission),
      );
      if (missingLocked.length > 0) {
        throw new AppError(
          409,
          'ADMIN_PERMISSIONS_LOCKED',
          'Core administrative permissions cannot be removed from the administrator role.',
        );
      }
    }

    const { ipAddress, userAgent } = getClientMeta(req);

    try {
      const updatedPermissions = await withTransaction(async (client) => {
        const applied = await replaceRolePermissions(client, {
          roleCode: code,
          permissionCodes,
          grantedBy: req.auth!.user.id,
        });

        await writeAuditLog(client, {
          actorUserId: req.auth!.user.id,
          eventType: 'role_permissions_updated',
          targetType: 'role',
          targetId: code,
          severity: 'warning',
          ipAddress,
          userAgent,
          metadata: { roleCode: code, permissionCount: applied.length },
        });

        return applied;
      });

      res.status(200).json({ roleCode: code, permissionCodes: updatedPermissions });
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('UNKNOWN_PERMISSIONS:')) {
        throw new AppError(
          400,
          'UNKNOWN_PERMISSION',
          'One or more supplied permission codes do not exist.',
        );
      }
      throw error;
    }
  },
);
