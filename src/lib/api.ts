import type { ApiErrorDetail, ApiErrorResponse } from '../../shared/schemas/api.ts';

export class ApiClientError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: ApiErrorDetail[];

  constructor(status: number, code: string, message: string, details?: ApiErrorDetail[]) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export async function apiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('X-Requested-With', 'XMLHttpRequest');

  if (init.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(path, {
    ...init,
    credentials: 'include',
    headers,
  });

  const contentType = response.headers.get('content-type') ?? '';
  const isJson = contentType.includes('application/json');

  if (!response.ok) {
    if (isJson) {
      const payload = (await response.json()) as Partial<ApiErrorResponse>;
      if (payload.error) {
        throw new ApiClientError(
          response.status,
          payload.error.code,
          payload.error.message,
          payload.error.details,
        );
      }
    }
    throw new ApiClientError(
      response.status,
      'REQUEST_FAILED',
      `Request failed with status ${response.status}.`,
    );
  }

  if (!isJson) {
    return undefined as T;
  }

  return (await response.json()) as T;
}
