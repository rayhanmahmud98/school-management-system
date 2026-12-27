import type { NextFunction, Request, Response } from 'express';
import { env } from '../config/env.ts';
import { AppError } from '../lib/errors.ts';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function getExpectedHosts(req: Request): string[] {
  const hosts: string[] = [];
  const forwardedHost = req.headers['x-forwarded-host'];
  if (typeof forwardedHost === 'string' && forwardedHost.trim()) {
    for (const entry of forwardedHost.split(',')) {
      const trimmed = entry.trim().toLowerCase();
      if (trimmed) {
        hosts.push(trimmed);
      }
    }
  }
  const host = req.headers.host;
  if (typeof host === 'string' && host.trim()) {
    hosts.push(host.trim().toLowerCase());
  }
  return hosts;
}

export function requireCsrfProtection(req: Request, _res: Response, next: NextFunction): void {
  if (SAFE_METHODS.has(req.method.toUpperCase())) {
    next();
    return;
  }

  const originHeader = req.headers.origin;
  if (typeof originHeader === 'string' && originHeader.trim()) {
    try {
      const parsedOrigin = new URL(originHeader);
      const originHost = parsedOrigin.host.toLowerCase();
      const expectedHosts = getExpectedHosts(req);
      const isAllowedCorsOrigin = env.corsAllowedOrigins.includes(parsedOrigin.origin);

      if (expectedHosts.includes(originHost) || isAllowedCorsOrigin) {
        next();
        return;
      }
    } catch {
      next(new AppError(403, 'CSRF_INVALID_ORIGIN', 'Request origin header is invalid.'));
      return;
    }

    next(new AppError(403, 'CSRF_ORIGIN_MISMATCH', 'Cross-origin state change rejected.'));
    return;
  }

  const requestedWith = req.headers['x-requested-with'];
  if (typeof requestedWith === 'string' && requestedWith.trim().toLowerCase() === 'xmlhttprequest') {
    next();
    return;
  }

  next(
    new AppError(
      403,
      'CSRF_CHECK_FAILED',
      'Missing Origin or X-Requested-With header for state-changing request.',
    ),
  );
}
