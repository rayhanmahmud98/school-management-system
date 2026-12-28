import type { ApiErrorDetail } from '../../shared/schemas/api.ts';

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: ApiErrorDetail[];

  constructor(
    statusCode: number,
    code: string,
    message: string,
    options?: { details?: ApiErrorDetail[]; cause?: unknown },
  ) {
    super(message, options?.cause ? { cause: options.cause } : undefined);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = options?.details;
  }
}

interface PgLikeError {
  code?: string;
  message?: string;
}

export function isPgError(error: unknown): error is PgLikeError {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof (error as { code?: unknown }).code === 'string'
  );
}

export function mapPgError(error: unknown): AppError | null {
  if (!isPgError(error)) {
    return null;
  }

  switch (error.code) {
    case '23505':
      return new AppError(409, 'UNIQUE_VIOLATION', 'A record with that value already exists.', {
        cause: error,
      });
    case '23503':
      return new AppError(400, 'FOREIGN_KEY_VIOLATION', 'Referenced record does not exist.', {
        cause: error,
      });
    case '23514':
      return new AppError(400, 'CHECK_VIOLATION', 'One or more values violate data integrity rules.', {
        cause: error,
      });
    case '22P02':
      return new AppError(400, 'INVALID_SYNTAX', 'Invalid identifier or value format.', {
        cause: error,
      });
    case '23P01':
      return new AppError(
        409,
        'RANGE_CONFLICT',
        'The requested date range conflicts with an existing record.',
        { cause: error },
      );
    case '55000':
      return new AppError(
        409,
        'STATE_CONFLICT',
        error.message || 'This record cannot be modified in its current state.',
        { cause: error },
      );
    case '40001':
    case '40P01':
      return new AppError(
        409,
        'RETRYABLE_CONFLICT',
        'A concurrent update conflicted with this operation. Please retry.',
        { cause: error },
      );
    case '42P01':
      return new AppError(
        503,
        'SCHEMA_NOT_READY',
        'Database schema has not been migrated yet. Run npm run db:migrate.',
        { cause: error },
      );
    case '28P01':
    case '3D000':
    case 'ECONNREFUSED':
    case 'ETIMEDOUT':
    case 'ENOTFOUND':
    case '57P01':
      return new AppError(
        503,
        'DATABASE_UNAVAILABLE',
        'PostgreSQL database is currently unavailable.',
        { cause: error },
      );
    default:
      return null;
  }
}
