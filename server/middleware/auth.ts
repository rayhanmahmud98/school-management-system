import type { NextFunction, Request, Response } from 'express';
import type { UserRole } from '../../shared/schemas/auth.ts';
import { env } from '../config/env.ts';
import { isAllowedDuringPasswordChange } from '../lib/accessControl.ts';
import { AppError } from '../lib/errors.ts';
import { clearSessionCookie, hashSessionToken } from '../lib/session.ts';
import { findActiveSessionByTokenHash, touchSession } from '../repositories/sessionRepository.ts';

function extractSessionToken(req: Request): string | null {
  const raw = req.cookies?.[env.SESSION_COOKIE_NAME];
  if (typeof raw !== 'string' || raw.trim().length < 20) {
    return null;
  }
  return raw.trim();
}

export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const rawToken = extractSessionToken(req);
  if (!rawToken) {
    next(new AppError(401, 'UNAUTHENTICATED', 'Sign in is required to access this resource.'));
    return;
  }

  const tokenHash = hashSessionToken(rawToken);
  const session = await findActiveSessionByTokenHash(tokenHash);
  if (!session) {
    clearSessionCookie(res);
    next(new AppError(401, 'SESSION_EXPIRED', 'Your session has expired. Please sign in again.'));
    return;
  }

  req.auth = {
    user: session.user,
    sessionId: session.sessionId,
    tokenHash: session.tokenHash,
    role: session.user.role,
  };

  if (
    session.user.mustChangePassword &&
    !isAllowedDuringPasswordChange(req.method, req.originalUrl)
  ) {
    next(
      new AppError(
        403,
        'PASSWORD_CHANGE_REQUIRED',
        'You must change your temporary password before accessing this resource.',
      ),
    );
    return;
  }

  void touchSession(session.sessionId).catch(() => {
    // Non-fatal metadata update.
  });

  next();
}

export function requireRole(...allowedRoles: UserRole[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.auth) {
      next(new AppError(401, 'UNAUTHENTICATED', 'Sign in is required to access this resource.'));
      return;
    }
    if (!allowedRoles.includes(req.auth.role)) {
      next(new AppError(403, 'FORBIDDEN', 'You do not have permission to perform this action.'));
      return;
    }
    next();
  };
}

export function hasPermission(userPermissions: string[], role: UserRole, required: string): boolean {
  if (role === 'admin') {
    return true;
  }
  return userPermissions.includes(required);
}

export function requirePermission(...requiredPermissions: string[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.auth) {
      next(new AppError(401, 'UNAUTHENTICATED', 'Sign in is required to access this resource.'));
      return;
    }
    if (req.auth.role === 'admin') {
      next();
      return;
    }
    const missing = requiredPermissions.filter(
      (permission) => !req.auth!.user.permissions.includes(permission),
    );
    if (missing.length > 0) {
      next(new AppError(403, 'FORBIDDEN', 'You do not have permission to perform this action.'));
      return;
    }
    next();
  };
}

export { extractSessionToken };
