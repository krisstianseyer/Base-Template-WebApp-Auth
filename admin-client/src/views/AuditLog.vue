<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import type { Page } from '@auth-template/shared';
import { api } from '../lib/api';
import { usePagedQuery } from '../lib/paged';
import Pager from '../components/Pager.vue';

interface AuditEntry {
  id: string;
  createdAt: string;
  actorUserId: string;
  action: string;
  targetType: string;
  targetId: string;
}

const actionFilter = ref('');
const targetFilter = ref('');

const { page, pageSize, data, error, pending, load } = usePagedQuery<AuditEntry>(
  ({ page: current, pageSize: size }) => {
    const params = new URLSearchParams({ page: String(current), pageSize: String(size) });
    if (actionFilter.value.trim()) params.set('action', actionFilter.value.trim());
    if (targetFilter.value.trim()) params.set('targetId', targetFilter.value.trim());
    return api.get<Page<AuditEntry>>(`/audit-log?${params.toString()}`);
  },
);

const rows = computed(() => data.value?.items ?? []);

// Filters are debounced like the search boxes; usePagedQuery only debounces its
// own query ref, and the audit log has two independent filters.
let filterTimer: ReturnType<typeof setTimeout> | undefined;
watch([actionFilter, targetFilter], () => {
  clearTimeout(filterTimer);
  filterTimer = setTimeout(() => {
    if (page.value !== 1) page.value = 1;
    else void load();
  }, 250);
});
onUnmounted(() => clearTimeout(filterTimer));
</script>

<template>
  <div>
    <div class="mb-6 flex flex-wrap items-center justify-between gap-3">
      <div class="flex items-center gap-2 font-mono text-xs uppercase tracking-widest text-text-muted">
        <span class="h-1.5 w-1.5 rounded-full bg-amber" />
        LOG — Audit log
      </div>
      <div class="flex flex-wrap gap-2">
        <label class="flex items-center gap-2">
          <span class="sr-only">Filter by action</span>
          <input
            v-model="actionFilter"
            type="text"
            placeholder="Filter by action"
            class="w-40 rounded border border-border bg-panel px-3 py-1.5 text-sm text-text placeholder:text-text-muted focus:border-amber"
          />
        </label>
        <label class="flex items-center gap-2">
          <span class="sr-only">Filter by target id</span>
          <input
            v-model="targetFilter"
            type="text"
            placeholder="Filter by target id"
            class="w-40 rounded border border-border bg-panel px-3 py-1.5 text-sm text-text placeholder:text-text-muted focus:border-amber"
          />
        </label>
      </div>
    </div>

    <p v-if="error" role="alert" class="mb-4 text-sm text-danger">{{ error }}</p>

    <div class="overflow-x-auto rounded border border-border">
      <table class="w-full min-w-[640px] border-collapse text-sm" :aria-busy="pending">
        <thead>
          <tr class="border-b border-border bg-panel font-mono text-xs uppercase tracking-widest text-text-muted">
            <th class="px-4 py-2.5 text-left font-medium">Timestamp</th>
            <th class="px-4 py-2.5 text-left font-medium">Actor</th>
            <th class="px-4 py-2.5 text-left font-medium">Action</th>
            <th class="px-4 py-2.5 text-left font-medium">Target</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="pending">
            <td colspan="4" class="bg-panel px-4 py-8 text-center text-sm text-text-muted">
              Loading audit entries…
            </td>
          </tr>
          <tr v-else-if="rows.length === 0">
            <td colspan="4" class="bg-panel px-4 py-8 text-center text-sm text-text-muted">
              {{ actionFilter || targetFilter ? 'No entries match these filters.' : 'No audit entries yet.' }}
            </td>
          </tr>
          <template v-else>
            <tr v-for="entry in rows" :key="entry.id" class="border-b border-border bg-panel last:border-b-0">
              <td class="px-4 py-2.5 font-mono tabular-nums text-text-muted">
                {{ entry.createdAt.slice(0, 19).replace('T', ' ') }}
              </td>
              <td class="px-4 py-2.5 font-mono text-xs text-text-muted">{{ entry.actorUserId }}</td>
              <td class="px-4 py-2.5 font-mono text-xs uppercase text-amber-text">{{ entry.action }}</td>
              <td class="px-4 py-2.5 font-mono text-xs text-text">{{ entry.targetType }}:{{ entry.targetId }}</td>
            </tr>
          </template>
        </tbody>
      </table>
    </div>

    <Pager
      :page="page"
      :page-size="pageSize"
      :total="data?.total ?? 0"
      noun="entries"
      @update:page="page = $event"
    />
  </div>
</template>
