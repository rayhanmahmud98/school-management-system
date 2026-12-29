import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import type { ApiErrorResponse } from '../../shared/schemas/api.ts';
import { AppError, mapPgError } from '../lib/errors.ts';
import { logger } from '../lib/logger.ts';

export function notFoundHandler(req: Request, _res: Response, next: NextFunction): void {
  next(new AppError(404, 'NOT_FOUND', `Route ${req.method} ${req.path} not found.`));
}

export function errorHandler(
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction,
): void {
  if (res.headersSent) {
    return;
  }

  let appError: AppError | null = null;

  if (err instanceof AppError) {
    appError = err;
  } else if (err instanceof ZodError) {
    appError = new AppError(400, 'VALIDATION_ERROR', 'Request validation failed.', {
      details: err.issues.map((issue) => ({
        field: issue.path.join('.') || 'request',
        message: issue.message,
      })),
    });
  } else if (
    typeof err === 'object' &&
    err !== null &&
    'type' in err &&
    (err as { type?: unknown }).type === 'entity.parse.failed'
  ) {
    appError = new AppError(400, 'INVALID_JSON', 'Request body contains invalid JSON.');
  } else if (
    typeof err === 'object' &&
    err !== null &&
    'type' in err &&
    (err as { type?: unknown }).type === 'entity.too.large'
  ) {
    appError = new AppError(413, 'PAYLOAD_TOO_LARGE', 'Request body exceeds the maximum permitted size.');
  } else {
    appError = mapPgError(err);
  }

  if (appError) {
    if (appError.statusCode >= 500) {
      logger.error('Request failed with server error', {
        requestId: req.requestId,
        code: appError.code,
        statusCode: appError.statusCode,
        path: req.originalUrl,
        method: req.method,
        error: appError.message,
      });
    }

    const payload: ApiErrorResponse = {
      error: {
        code: appError.code,
        message: appError.message,
        ...(appError.details ? { details: appError.details } : {}),
        requestId: req.requestId,
      },
    };
    res.status(appError.statusCode).json(payload);
    return;
  }

  logger.error('Unhandled request error', {
    requestId: req.requestId,
    path: req.originalUrl,
    method: req.method,
    error: err instanceof Error ? err.message : 'Unknown error',
  });

  const fallbackPayload: ApiErrorResponse = {
    error: {
      code: 'INTERNAL_SERVER_ERROR',
      message: 'An unexpected server error occurred.',
      requestId: req.requestId,
    },
  };
  res.status(500).json(fallbackPayload);
}
