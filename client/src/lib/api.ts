import {
  ApiFailure,
  createApi as createBaseApi,
  type ApiBody,
  type ApiClient,
} from '@auth-template/shared';
import router from '../router';
import { markMaintenance } from '../stores/status';

/** Options this SPA passes to the shared API factory. */
export interface ClientApiOptions {
  /** Called when an authenticated request comes back 401 (not for /auth/*). */
  onUnauthorized?: () => void;
  /** Called when the API answers 503 `maintenance`, before the failure is rethrown. */
  onMaintenance?: (failure: ApiFailure) => void;
}

/**
 * `createApi` with the client-wide maintenance hook layered on top of the
 * shared client. Every method keeps the shared signatures, so call sites do
 * not change.
 */
export function createApi(basePath: string, options: ClientApiOptions = {}): ApiClient {
  const base = createBaseApi(basePath, { onUnauthorized: options.onUnauthorized });

  function guard<T>(request: Promise<T>): Promise<T> {
    return request.catch((error: unknown) => {
      if (error instanceof ApiFailure && error.code === 'maintenance') {
        options.onMaintenance?.(error);
      }
      throw error;
    });
  }

  return {
    get: <T>(path: string) => guard(base.get<T>(path)),
    post: <T>(path: string, body?: ApiBody) => guard(base.post<T>(path, body)),
    put: <T>(path: string, body?: ApiBody) => guard(base.put<T>(path, body)),
    patch: <T>(path: string, body?: ApiBody) => guard(base.patch<T>(path, body)),
    del: <T>(path: string, body?: ApiBody) => guard(base.del<T>(path, body)),
  };
}

/** Coalesces a burst of concurrent 503s into one navigation. */
let redirecting = false;

/** Keeps the guard's cached state in sync, then shows the interstitial. */
function redirectToMaintenance(failure: ApiFailure): void {
  markMaintenance(failure.message);
  const current = router.currentRoute.value;
  if (current.name === 'maintenance' || redirecting) return;
  // The very first navigation has no resolved route yet; the guard owns that
  // case, so replacing here would only race it.
  if (!current.name) return;
  redirecting = true;
  void router
    .replace({ name: 'maintenance' })
    .catch(() => {})
    .finally(() => {
      redirecting = false;
    });
}

/** Same-origin `/api` client; a 503 maintenance answer hands off to /maintenance. */
export const api = createApi('/api', { onMaintenance: redirectToMaintenance });

export function isUnauthorized(error: unknown): boolean {
  return error instanceof ApiFailure && error.status === 401;
}

export function errorMessage(error: unknown): string {
  if (error instanceof ApiFailure || error instanceof Error) return error.message;
  return 'Something went wrong.';
}

export { ApiFailure };
