import { Router, type Request } from 'express';
import {
  createUserSchema,
  listUsersQuerySchema,
  resetUserPasswordSchema,
  updateUserSchema,
  updateUserStatusSchema,
  userSessionParamsSchema,
  uuidParamsSchema,
} from '../../../shared/schemas/admin.ts';
import { withTransaction } from '../../db/pool.ts';
import { AppError } from '../../lib/errors.ts';
import { hashPassword } from '../../lib/password.ts';
import { requireAuth, requirePermission } from '../../middleware/auth.ts';
import { parseWithZod, validate } from '../../middleware/validate.ts';
import {
  countActiveAdmins,
  createAdminManagedUser,
  getAdminUserById,
  listUsers,
  resetAdminUserPassword,
  setAdminUserActiveStatus,
  updateAdminManagedUser,
} from '../../repositories/adminUserRepository.ts';
import {
  deleteAllSessionsForUser,
  deleteSessionForUser,
  listUserSessions,
} from '../../repositories/sessionRepository.ts';
import { writeAuditLog } from '../../repositories/userRepository.ts';

export const adminUsersRouter = Router();

adminUsersRouter.use(requireAuth);

function getClientMeta(req: Request): { ipAddress: string | null; userAgent: string | null } {
  const ip = typeof req.ip === 'string' && req.ip.trim() ? req.ip.trim().slice(0, 128) : null;
  const uaHeader = req.headers['user-agent'];
  const userAgent =
    typeof uaHeader === 'string' && uaHeader.trim() ? uaHeader.trim().slice(0, 512) : null;
  return { ipAddress: ip, userAgent };
}

adminUsersRouter.get('/', requirePermission('users.read'), async (req, res) => {
  const filters = parseWithZod(listUsersQuerySchema, req.query);
  const result = await listUsers(filters);
  res.status(200).json(result);
});

adminUsersRouter.get(
  '/:id',
  requirePermission('users.read'),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const user = await getAdminUserById(id);
    if (!user) {
      throw new AppError(404, 'USER_NOT_FOUND', 'User account not found.');
    }
    res.status(200).json({ user });
  },
);

adminUsersRouter.post(
  '/',
  requirePermission('users.create'),
  validate({ body: createUserSchema }),
  async (req, res) => {
    const input = req.body as {
      fullName: string;
      email: string;
      phone: string | null;
      role: 'admin' | 'principal' | 'teacher' | 'accountant' | 'staff' | 'student' | 'parent';
      password: string;
      mustChangePassword: boolean;
    };

    if (input.role === 'admin' && req.auth!.role !== 'admin') {
      throw new AppError(
        403,
        'ADMIN_PRIVILEGE_REQUIRED',
        'Only an administrator can assign the administrator role.',
      );
    }

    const passwordHash = await hashPassword(input.password);
    const { ipAddress, userAgent } = getClientMeta(req);

    const created = await withTransaction(async (client) => {
      const user = await createAdminManagedUser(client, {
        fullName: input.fullName,
        email: input.email,
        phone: input.phone,
        role: input.role,
        passwordHash,
        mustChangePassword: input.mustChangePassword,
        createdBy: req.auth!.user.id,
      });

      await writeAuditLog(client, {
        actorUserId: req.auth!.user.id,
        eventType: 'user_created',
        targetType: 'user',
        targetId: user.id,
        severity: input.role === 'admin' ? 'warning' : 'info',
        ipAddress,
        userAgent,
        metadata: { email: user.email, role: user.role },
      });

      return user;
    });

    res.status(201).json({ user: created });
  },
);

adminUsersRouter.patch(
  '/:id',
  requirePermission('users.update'),
  validate({ body: updateUserSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const input = req.body as {
      fullName?: string;
      email?: string;
      phone?: string | null;
      role?: 'admin' | 'principal' | 'teacher' | 'accountant' | 'staff' | 'student' | 'parent';
    };

    const existing = await getAdminUserById(id);
    if (!existing) {
      throw new AppError(404, 'USER_NOT_FOUND', 'User account not found.');
    }

    if ((existing.role === 'admin' || input.role === 'admin') && req.auth!.role !== 'admin') {
      throw new AppError(
        403,
        'ADMIN_PRIVILEGE_REQUIRED',
        'Only an administrator can modify administrator accounts or assign the administrator role.',
      );
    }

    const { ipAddress, userAgent } = getClientMeta(req);

    const updated = await withTransaction(async (client) => {
      const demotingAdmin =
        existing.role === 'admin' && input.role !== undefined && input.role !== 'admin';
      if (demotingAdmin && existing.isActive) {
        const activeAdmins = await countActiveAdmins(client);
        if (activeAdmins <= 1) {
          throw new AppError(
            409,
            'LAST_ADMIN_PROTECTED',
            'Cannot demote the last active administrator account.',
          );
        }
      }

      const user = await updateAdminManagedUser(client, id, input);
      if (!user) {
        return null;
      }

      await writeAuditLog(client, {
        actorUserId: req.auth!.user.id,
        eventType: 'user_updated',
        targetType: 'user',
        targetId: user.id,
        severity: demotingAdmin || (input.role && input.role !== existing.role) ? 'warning' : 'info',
        ipAddress,
        userAgent,
        metadata: {
          previousRole: existing.role,
          nextRole: user.role,
          updatedFields: Object.keys(input),
        },
      });

      return user;
    });

    if (!updated) {
      throw new AppError(404, 'USER_NOT_FOUND', 'User account not found.');
    }

    res.status(200).json({ user: updated });
  },
);

adminUsersRouter.patch(
  '/:id/status',
  requirePermission('users.deactivate'),
  validate({ body: updateUserStatusSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const { isActive, reason } = req.body as { isActive: boolean; reason?: string };

    if (!isActive && id === req.auth!.user.id) {
      throw new AppError(
        409,
        'CANNOT_DEACTIVATE_SELF',
        'You cannot deactivate your own currently signed-in account.',
      );
    }

    const existing = await getAdminUserById(id);
    if (!existing) {
      throw new AppError(404, 'USER_NOT_FOUND', 'User account not found.');
    }

    if (existing.role === 'admin' && req.auth!.role !== 'admin') {
      throw new AppError(
        403,
        'ADMIN_PRIVILEGE_REQUIRED',
        'Only an administrator can change the status of an administrator account.',
      );
    }

    const { ipAddress, userAgent } = getClientMeta(req);

    const updated = await withTransaction(async (client) => {
      if (!isActive && existing.role === 'admin' && existing.isActive) {
        const activeAdmins = await countActiveAdmins(client);
        if (activeAdmins <= 1) {
          throw new AppError(
            409,
            'LAST_ADMIN_PROTECTED',
            'Cannot deactivate the last active administrator account.',
          );
        }
      }

      const user = await setAdminUserActiveStatus(client, {
        userId: id,
        isActive,
        actorUserId: req.auth!.user.id,
      });
      if (!user) {
        return null;
      }

      if (!isActive) {
        await client.query('DELETE FROM sessions WHERE user_id = $1', [id]);
      }

      await writeAuditLog(client, {
        actorUserId: req.auth!.user.id,
        eventType: isActive ? 'user_activated' : 'user_deactivated',
        targetType: 'user',
        targetId: id,
        severity: isActive ? 'info' : 'warning',
        ipAddress,
        userAgent,
        metadata: { email: user.email, ...(reason ? { reason } : {}) },
      });

      return user;
    });

    if (!updated) {
      throw new AppError(404, 'USER_NOT_FOUND', 'User account not found.');
    }

    res.status(200).json({ user: updated });
  },
);

adminUsersRouter.post(
  '/:id/reset-password',
  requirePermission('users.reset_password'),
  validate({ body: resetUserPasswordSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const { newPassword, mustChangePassword, revokeSessions } = req.body as {
      newPassword: string;
      mustChangePassword: boolean;
      revokeSessions: boolean;
    };

    const existing = await getAdminUserById(id);
    if (!existing) {
      throw new AppError(404, 'USER_NOT_FOUND', 'User account not found.');
    }

    if (existing.role === 'admin' && req.auth!.role !== 'admin') {
      throw new AppError(
        403,
        'ADMIN_PRIVILEGE_REQUIRED',
        'Only an administrator can reset an administrator account password.',
      );
    }

    const passwordHash = await hashPassword(newPassword);
    const { ipAddress, userAgent } = getClientMeta(req);

    await withTransaction(async (client) => {
      const updated = await resetAdminUserPassword(client, {
        userId: id,
        passwordHash,
        mustChangePassword,
      });
      if (!updated) {
        throw new AppError(404, 'USER_NOT_FOUND', 'User account not found.');
      }

      let revokedCount = 0;
      if (revokeSessions) {
        const result = await client.query('DELETE FROM sessions WHERE user_id = $1', [id]);
        revokedCount = result.rowCount ?? 0;
      }

      await writeAuditLog(client, {
        actorUserId: req.auth!.user.id,
        eventType: 'user_password_reset',
        targetType: 'user',
        targetId: id,
        severity: 'warning',
        ipAddress,
        userAgent,
        metadata: { email: existing.email, mustChangePassword, revokedCount },
      });
    });

    res.status(200).json({ success: true });
  },
);

adminUsersRouter.get(
  '/:id/sessions',
  requirePermission('sessions.revoke_any'),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const existing = await getAdminUserById(id);
    if (!existing) {
      throw new AppError(404, 'USER_NOT_FOUND', 'User account not found.');
    }
    if (existing.role === 'admin' && req.auth!.role !== 'admin') {
      throw new AppError(
        403,
        'ADMIN_PRIVILEGE_REQUIRED',
        'Only an administrator can inspect administrator sessions.',
      );
    }
    const sessions = await listUserSessions(id, req.auth!.sessionId);
    res.status(200).json({ sessions });
  },
);

adminUsersRouter.delete(
  '/:id/sessions',
  requirePermission('sessions.revoke_any'),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const existing = await getAdminUserById(id);
    if (!existing) {
      throw new AppError(404, 'USER_NOT_FOUND', 'User account not found.');
    }
    if (existing.role === 'admin' && req.auth!.role !== 'admin') {
      throw new AppError(
        403,
        'ADMIN_PRIVILEGE_REQUIRED',
        'Only an administrator can revoke administrator sessions.',
      );
    }

    const revokedCount = await deleteAllSessionsForUser(id);
    const { ipAddress, userAgent } = getClientMeta(req);
    await writeAuditLog(null, {
      actorUserId: req.auth!.user.id,
      eventType: 'admin_revoked_all_user_sessions',
      targetType: 'user',
      targetId: id,
      severity: 'warning',
      ipAddress,
      userAgent,
      metadata: { revokedCount },
    }).catch(() => {});

    res.status(200).json({ success: true, revokedCount });
  },
);

adminUsersRouter.delete(
  '/:id/sessions/:sessionId',
  requirePermission('sessions.revoke_any'),
  async (req, res) => {
    const { id, sessionId } = parseWithZod(userSessionParamsSchema, req.params);
    const existing = await getAdminUserById(id);
    if (!existing) {
      throw new AppError(404, 'USER_NOT_FOUND', 'User account not found.');
    }
    if (existing.role === 'admin' && req.auth!.role !== 'admin') {
      throw new AppError(
        403,
        'ADMIN_PRIVILEGE_REQUIRED',
        'Only an administrator can revoke administrator sessions.',
      );
    }

    const deleted = await deleteSessionForUser(sessionId, id);
    if (!deleted) {
      throw new AppError(404, 'SESSION_NOT_FOUND', 'Active session not found.');
    }

    const { ipAddress, userAgent } = getClientMeta(req);
    await writeAuditLog(null, {
      actorUserId: req.auth!.user.id,
      eventType: 'admin_revoked_user_session',
      targetType: 'session',
      targetId: sessionId,
      severity: 'warning',
      ipAddress,
      userAgent,
      metadata: { targetUserId: id },
    }).catch(() => {});

    res.status(200).json({ success: true });
  },
);
