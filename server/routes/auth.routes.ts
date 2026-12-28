import { Router, type Request } from 'express';
import {
  bootstrapAdminSchema,
  changePasswordSchema,
  loginSchema,
  sessionIdParamsSchema,
  type AuthSessionState,
} from '../../shared/schemas/auth.ts';
import { hasDatabaseConfig } from '../config/env.ts';
import { checkDatabaseReadiness, withTransaction } from '../db/pool.ts';
import { AppError } from '../lib/errors.ts';
import { DUMMY_PASSWORD_HASH, hashPassword, verifyPassword } from '../lib/password.ts';
import {
  AuthRateLimiter,
  BOOTSTRAP_IP_POLICY,
  LOGIN_ACCOUNT_SOFT_POLICY,
  LOGIN_IP_ACCOUNT_POLICY,
  LOGIN_IP_POLICY,
  normalizeAccountKey,
  PASSWORD_CHANGE_POLICY,
} from '../lib/rateLimit.ts';
import {
  clearSessionCookie,
  generateSessionToken,
  getSessionExpiryDate,
  hashSessionToken,
  setSessionCookie,
} from '../lib/session.ts';
import { extractSessionToken, requireAuth } from '../middleware/auth.ts';
import { validate } from '../middleware/validate.ts';
import {
  createSession,
  deleteAllSessionsForUser,
  deleteSessionByTokenHash,
  deleteSessionForUser,
  findActiveSessionByTokenHash,
  listUserSessions,
} from '../repositories/sessionRepository.ts';
import {
  countUsers,
  createBootstrapAdmin,
  findUserByEmail,
  findUserPasswordHashById,
  recordUserLogin,
  writeAuditLog,
} from '../repositories/userRepository.ts';

export const authRouter = Router();

const authRateLimiter = new AuthRateLimiter();

function getClientMeta(req: Request): { ipAddress: string | null; userAgent: string | null } {
  const ip = typeof req.ip === 'string' && req.ip.trim() ? req.ip.trim().slice(0, 128) : null;
  const uaHeader = req.headers['user-agent'];
  const userAgent =
    typeof uaHeader === 'string' && uaHeader.trim() ? uaHeader.trim().slice(0, 512) : null;
  return { ipAddress: ip, userAgent };
}

authRouter.get('/session', async (req, res) => {
  if (!hasDatabaseConfig()) {
    const state: AuthSessionState = {
      authenticated: false,
      user: null,
      sessionId: null,
      databaseConfigured: false,
      databaseReady: false,
      setupRequired: null,
    };
    res.status(200).json(state);
    return;
  }

  const readiness = await checkDatabaseReadiness();
  if (!readiness.connected || !readiness.schemaReady) {
    const state: AuthSessionState = {
      authenticated: false,
      user: null,
      sessionId: null,
      databaseConfigured: readiness.configured,
      databaseReady: false,
      setupRequired: null,
    };
    res.status(200).json(state);
    return;
  }

  const rawToken = extractSessionToken(req);
  if (rawToken) {
    const tokenHash = hashSessionToken(rawToken);
    const session = await findActiveSessionByTokenHash(tokenHash);
    if (session) {
      const state: AuthSessionState = {
        authenticated: true,
        user: session.user,
        sessionId: session.sessionId,
        databaseConfigured: true,
        databaseReady: true,
        setupRequired: false,
      };
      res.status(200).json(state);
      return;
    }
    clearSessionCookie(res);
  }

  const totalUsers = await countUsers();
  const state: AuthSessionState = {
    authenticated: false,
    user: null,
    sessionId: null,
    databaseConfigured: true,
    databaseReady: true,
    setupRequired: totalUsers === 0,
  };
  res.status(200).json(state);
});

authRouter.post(
  '/bootstrap-admin',
  validate({ body: bootstrapAdminSchema }),
  async (req, res) => {
    const { ipAddress, userAgent } = getClientMeta(req);
    authRateLimiter.consume(`bootstrap:${ipAddress ?? 'unknown'}`, BOOTSTRAP_IP_POLICY);

    const { fullName, email, password } = req.body as {
      fullName: string;
      email: string;
      password: string;
    };
    const passwordHash = await hashPassword(password);
    const rawToken = generateSessionToken();
    const tokenHash = hashSessionToken(rawToken);
    const expiresAt = getSessionExpiryDate();

    const result = await withTransaction(async (client) => {
      const user = await createBootstrapAdmin(client, { email, fullName, passwordHash });
      if (!user) {
        return null;
      }
      const sessionId = await createSession(client, {
        userId: user.id,
        tokenHash,
        userAgent,
        ipAddress,
        expiresAt,
      });
      await writeAuditLog(client, {
        actorUserId: user.id,
        eventType: 'admin_bootstrapped',
        ipAddress,
        userAgent,
        metadata: { email: user.email },
      });
      return { user, sessionId };
    });

    if (!result) {
      throw new AppError(
        409,
        'BOOTSTRAP_ALREADY_COMPLETED',
        'An administrator account has already been created. Please sign in instead.',
      );
    }

    setSessionCookie(res, rawToken, expiresAt);
    res.status(201).json({
      authenticated: true,
      user: result.user,
      sessionId: result.sessionId,
    });
  },
);

authRouter.post('/login', validate({ body: loginSchema }), async (req, res) => {
  const { ipAddress, userAgent } = getClientMeta(req);
  const { email, password } = req.body as { email: string; password: string };
  const ipKey = ipAddress ?? 'unknown';
  const accountKey = normalizeAccountKey(email);
  authRateLimiter.consume(`login:ip:${ipKey}`, LOGIN_IP_POLICY);
  authRateLimiter.consume(`login:ip_acct:${ipKey}:${accountKey}`, LOGIN_IP_ACCOUNT_POLICY);
  authRateLimiter.consume(`login:acct:${accountKey}`, LOGIN_ACCOUNT_SOFT_POLICY);

  const user = await findUserByEmail(email);
  const candidateHash = user ? user.passwordHash : DUMMY_PASSWORD_HASH;
  const passwordMatches = await verifyPassword(password, candidateHash);

  if (!user || !user.isActive || !passwordMatches) {
    await writeAuditLog(null, {
      actorUserId: user?.id ?? null,
      eventType: 'login_failed',
      ipAddress,
      userAgent,
      metadata: { reason: !user ? 'unknown_account' : !user.isActive ? 'inactive' : 'bad_password' },
    }).catch(() => {
      // Never leak audit write failure during failed auth.
    });
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email address or password.');
  }

  const rawToken = generateSessionToken();
  const tokenHash = hashSessionToken(rawToken);
  const expiresAt = getSessionExpiryDate();

  const { sessionId, lastLoginAt } = await withTransaction(async (client) => {
    const updatedLogin = await recordUserLogin(client, user.id);
    const createdSessionId = await createSession(client, {
      userId: user.id,
      tokenHash,
      userAgent,
      ipAddress,
      expiresAt,
    });
    await writeAuditLog(client, {
      actorUserId: user.id,
      eventType: 'login_succeeded',
      ipAddress,
      userAgent,
    });
    return { sessionId: createdSessionId, lastLoginAt: updatedLogin };
  });

  authRateLimiter.reset(`login:ip_acct:${ipKey}:${accountKey}`);
  setSessionCookie(res, rawToken, expiresAt);
  res.status(200).json({
    authenticated: true,
    user: {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      phone: user.phone,
      role: user.role,
      mustChangePassword: user.mustChangePassword,
      permissions: user.permissions,
      createdAt: user.createdAt,
      lastLoginAt: lastLoginAt.toISOString(),
    },
    sessionId,
  });
});

authRouter.post('/logout', async (req, res) => {
  const rawToken = extractSessionToken(req);
  if (rawToken && hasDatabaseConfig()) {
    const tokenHash = hashSessionToken(rawToken);
    const { ipAddress, userAgent } = getClientMeta(req);
    const existing = await findActiveSessionByTokenHash(tokenHash).catch(() => null);
    await deleteSessionByTokenHash(tokenHash).catch(() => {
      // Always clear client cookie even if DB delete fails.
    });
    if (existing) {
      await writeAuditLog(null, {
        actorUserId: existing.user.id,
        eventType: 'logout',
        ipAddress,
        userAgent,
      }).catch(() => {});
    }
  }
  clearSessionCookie(res);
  res.status(200).json({ success: true });
});

authRouter.post('/logout-all', requireAuth, async (req, res) => {
  const { ipAddress, userAgent } = getClientMeta(req);
  const revokedCount = await deleteAllSessionsForUser(req.auth!.user.id);
  await writeAuditLog(null, {
    actorUserId: req.auth!.user.id,
    eventType: 'logout_all',
    ipAddress,
    userAgent,
    metadata: { revokedCount },
  }).catch(() => {});
  clearSessionCookie(res);
  res.status(200).json({ success: true, revokedCount });
});

authRouter.get('/sessions', requireAuth, async (req, res) => {
  const sessions = await listUserSessions(req.auth!.user.id, req.auth!.sessionId);
  res.status(200).json({ sessions });
});

authRouter.delete(
  '/sessions/:id',
  requireAuth,
  validate({ params: sessionIdParamsSchema }),
  async (req, res) => {
    const targetId = String(req.params.id);
    const deleted = await deleteSessionForUser(targetId, req.auth!.user.id);
    if (!deleted) {
      throw new AppError(404, 'SESSION_NOT_FOUND', 'Active session not found.');
    }

    const { ipAddress, userAgent } = getClientMeta(req);
    await writeAuditLog(null, {
      actorUserId: req.auth!.user.id,
      eventType: 'session_revoked',
      ipAddress,
      userAgent,
      metadata: { revokedSessionId: targetId },
    }).catch(() => {});

    const isCurrent = targetId === req.auth!.sessionId;
    if (isCurrent) {
      clearSessionCookie(res);
    }

    res.status(200).json({ success: true, signedOutCurrent: isCurrent });
  },
);

authRouter.post(
  '/change-password',
  requireAuth,
  validate({ body: changePasswordSchema }),
  async (req, res) => {
    const { currentPassword, newPassword } = req.body as {
      currentPassword: string;
      newPassword: string;
    };
    const userId = req.auth!.user.id;
    const { ipAddress, userAgent } = getClientMeta(req);
    authRateLimiter.consume(`pwd_change:${userId}:${ipAddress ?? 'unknown'}`, PASSWORD_CHANGE_POLICY);
    const storedHash = await findUserPasswordHashById(userId);
    if (!storedHash) {
      throw new AppError(404, 'USER_NOT_FOUND', 'User account not found.');
    }

    const matches = await verifyPassword(currentPassword, storedHash);
    if (!matches) {
      throw new AppError(400, 'INVALID_CURRENT_PASSWORD', 'Current password is incorrect.');
    }

    const newHash = await hashPassword(newPassword);
    const rotatedRawToken = generateSessionToken();
    const rotatedTokenHash = hashSessionToken(rotatedRawToken);
    const rotatedExpiresAt = getSessionExpiryDate();

    await withTransaction(async (client) => {
      await client.query(
        `UPDATE users
         SET password_hash = $1, must_change_password = FALSE, updated_at = NOW()
         WHERE id = $2 AND deleted_at IS NULL`,
        [newHash, userId],
      );
      // Rotate current session token and revoke all other sessions for security (SEC-10).
      await client.query(
        `UPDATE sessions
         SET token_hash = $1, expires_at = $2, last_seen_at = NOW()
         WHERE id = $3 AND user_id = $4`,
        [rotatedTokenHash, rotatedExpiresAt, req.auth!.sessionId, userId],
      );
      await client.query(
        `DELETE FROM sessions WHERE user_id = $1 AND id <> $2`,
        [userId, req.auth!.sessionId],
      );
      await writeAuditLog(client, {
        actorUserId: userId,
        eventType: 'password_changed',
        targetType: 'user',
        targetId: userId,
        severity: 'info',
        ipAddress,
        userAgent,
      });
    });

    authRateLimiter.reset(`pwd_change:${userId}:${ipAddress ?? 'unknown'}`);
    setSessionCookie(res, rotatedRawToken, rotatedExpiresAt);
    res.status(200).json({ success: true });
  },
);
