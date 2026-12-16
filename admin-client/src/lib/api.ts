/**
 * The whole HTTP layer. Cookie sessions mean no token handling; origin-based CSRF
 * means no token header. What is left is: prefix the path, send credentials, and
 * turn the server's error envelope into a throwable.
 */
import type { ApiError } from '@auth-template/shared';

export class ApiFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiFailure';
  }
}

type Body = Record<string, unknown> | undefined;

async function request<T>(method: string, path: string, body?: Body): Promise<T> {
  const res = await fetch(`/admin/api${path}`, {
    method,
    credentials: 'same-origin',
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });

  if (res.status === 204) return undefined as T;

  const payload = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/auth/')) {
      window.location.href = '/login';
    }
    const err = (payload ?? {}) as Partial<ApiError>;
    throw new ApiFailure(
      res.status,
      err.error ?? 'unknown_error',
      err.message ?? 'Something went wrong.',
      err.details,
    );
  }
  return payload as T;
}

export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body?: Body) => request<T>('POST', path, body),
  put: <T>(path: string, body?: Body) => request<T>('PUT', path, body),
  del: <T>(path: string) => request<T>('DELETE', path),
};
