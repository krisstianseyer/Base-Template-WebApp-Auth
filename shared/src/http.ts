/**
 * One HTTP layer for both SPAs. Cookie sessions mean no token handling;
 * origin-based CSRF means no token header. What is left is: prefix the path,
 * send credentials, and turn the server's error envelope into a throwable.
 */
import type { ApiError } from './api-types';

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

export type ApiBody = Record<string, unknown> | undefined;

export interface ApiClientOptions {
  /** Called when an authenticated request comes back 401 (not for /auth/*). */
  onUnauthorized?: () => void;
  /** Per-request budget in ms. Defaults to 20s. */
  timeoutMs?: number;
}

export interface ApiClient {
  get: <T>(path: string) => Promise<T>;
  post: <T>(path: string, body?: ApiBody) => Promise<T>;
  put: <T>(path: string, body?: ApiBody) => Promise<T>;
  patch: <T>(path: string, body?: ApiBody) => Promise<T>;
  del: <T>(path: string, body?: ApiBody) => Promise<T>;
}

/** Sockets that stall used to hang the UI forever; a request now has a budget. */
const DEFAULT_TIMEOUT_MS = 20_000;

/** `basePath` is the same-origin prefix, e.g. `/api` or `/admin/api`. */
export function createApi(basePath: string, options: ApiClientOptions = {}): ApiClient {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  async function request<T>(method: string, path: string, body?: ApiBody): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${basePath}${path}`, {
        method,
        credentials: 'same-origin',
        headers: body ? { 'content-type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      // AbortSignal.timeout aborts with a TimeoutError; anything else here is a
      // transport failure (offline, DNS, TLS). Both become the same failure shape
      // so callers do not need to know which.
      const timedOut = err instanceof DOMException && err.name === 'TimeoutError';
      throw new ApiFailure(
        0,
        timedOut ? 'timeout' : 'network_error',
        timedOut ? 'The server took too long to respond.' : 'Could not reach the server.',
      );
    }

    if (res.status === 204) return undefined as T;

    const text = await res.text();
    let parsed: unknown;
    let malformed = false;
    if (text.length > 0) {
      try {
        parsed = JSON.parse(text);
      } catch {
        malformed = true;
      }
    }

    if (!res.ok) {
      if (res.status === 401 && !path.startsWith('/auth/')) options.onUnauthorized?.();
      const err = (malformed ? {} : (parsed ?? {})) as Partial<ApiError>;
      throw new ApiFailure(
        res.status,
        err.error ?? 'unknown_error',
        err.message ?? 'Something went wrong.',
        err.details,
      );
    }
    // A 2xx that is not JSON means a proxy, captive portal, or a misrouted
    // static file answered instead of the API. Returning `null` here used to
    // surface as a TypeError deep inside a view; fail at the boundary instead.
    if (malformed) {
      throw new ApiFailure(502, 'bad_response', 'The server sent an unexpected response.');
    }
    return parsed as T;
  }

  return {
    get: <T>(path: string) => request<T>('GET', path),
    post: <T>(path: string, body?: ApiBody) => request<T>('POST', path, body),
    put: <T>(path: string, body?: ApiBody) => request<T>('PUT', path, body),
    patch: <T>(path: string, body?: ApiBody) => request<T>('PATCH', path, body),
    del: <T>(path: string, body?: ApiBody) => request<T>('DELETE', path, body),
  };
}
