import { ref, type Ref } from 'vue';
import { ApiFailure } from './api';

export interface Async<T> {
  data: Ref<T | null>;
  error: Ref<string | null>;
  pending: Ref<boolean>;
  run: () => Promise<void>;
}

/** No caching, no dedupe, no retries — views that refetch call run() explicitly. */
export function useAsync<T>(fn: () => Promise<T>, immediate = true): Async<T> {
  const data = ref<T | null>(null) as Ref<T | null>;
  const error = ref<string | null>(null);
  const pending = ref(false);

  async function run() {
    pending.value = true;
    error.value = null;
    try {
      data.value = await fn();
    } catch (e) {
      error.value = e instanceof ApiFailure ? e.message : 'Something went wrong.';
    } finally {
      pending.value = false;
    }
  }

  if (immediate) void run();
  return { data, error, pending, run };
}
