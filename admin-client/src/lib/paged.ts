import { ref, watch, type Ref } from 'vue';
import type { Page } from '@auth-template/shared';
import { ApiFailure } from './api';

export interface PagedQuery<T> {
  q: Ref<string>;
  page: Ref<number>;
  pageSize: number;
  data: Ref<Page<T> | null>;
  error: Ref<string | null>;
  pending: Ref<boolean>;
  load: () => Promise<void>;
}

/**
 * Search + offset paging for the admin list endpoints. The query ref is
 * debounced so typing doesn't fire a request per keystroke.
 */
export function usePagedQuery<T>(
  fetcher: (params: { q: string; page: number; pageSize: number }) => Promise<Page<T>>,
  pageSize = 25,
): PagedQuery<T> {
  const q = ref('');
  const page = ref(1);
  const data = ref<Page<T> | null>(null) as Ref<Page<T> | null>;
  const error = ref<string | null>(null);
  const pending = ref(false);
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function load(): Promise<void> {
    pending.value = true;
    error.value = null;
    try {
      data.value = await fetcher({ q: q.value.trim(), page: page.value, pageSize });
    } catch (e) {
      error.value = e instanceof ApiFailure ? e.message : 'Something went wrong.';
    } finally {
      pending.value = false;
    }
  }

  watch(q, () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (page.value !== 1) page.value = 1;
      else void load();
    }, 250);
  });
  watch(page, () => void load());
  void load();

  return { q, page, pageSize, data, error, pending, load };
}
