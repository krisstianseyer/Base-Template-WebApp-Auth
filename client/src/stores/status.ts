import { reactive } from 'vue';

/** How long a `/api/status` answer is trusted before it is fetched again. */
const CACHE_MS = 30_000;

/** The one maintenance flag the whole SPA reads. */
export const status = reactive({
  maintenance: false,
  message: '',
  ready: false,
});

let fetchedAt = 0;
let inflight: Promise<void> | null = null;

function isStale(): boolean {
  return !status.ready || Date.now() - fetchedAt > CACHE_MS;
}

/**
 * Reads `/api/status` unless a fresh answer is already cached. Never rejects:
 * a failed check leaves the app usable and is treated as "no maintenance".
 */
export async function loadStatus(force = false): Promise<void> {
  if (inflight) return inflight;
  if (!force && !isStale()) return;

  inflight = (async () => {
    try {
      const response = await fetch('/api/status', {
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { accept: 'application/json' },
      });
      if (!response.ok) {
        status.maintenance = false;
        return;
      }
      const body = (await response.json()) as { maintenance?: unknown; message?: unknown };
      status.maintenance = body.maintenance === true;
      status.message = typeof body.message === 'string' ? body.message : '';
    } catch {
      status.maintenance = false;
    } finally {
      status.ready = true;
      fetchedAt = Date.now();
      inflight = null;
    }
  })();

  return inflight;
}

/**
 * Records a 503 `maintenance` answer observed by the API layer, so the guard
 * agrees with the request that just failed instead of bouncing off its cache.
 */
export function markMaintenance(message = ''): void {
  status.maintenance = true;
  if (message) status.message = message;
  status.ready = true;
  fetchedAt = Date.now();
}

export function isMaintenance(): boolean {
  return status.maintenance;
}
