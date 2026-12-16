<script setup lang="ts">
import { computed } from 'vue';

const props = defineProps<{ page: number; pageSize: number; total: number; noun?: string }>();
const emit = defineEmits<{ 'update:page': [page: number] }>();

const pages = computed(() => Math.max(1, Math.ceil(props.total / props.pageSize)));
const first = computed(() => (props.total === 0 ? 0 : (props.page - 1) * props.pageSize + 1));
const last = computed(() => Math.min(props.total, props.page * props.pageSize));

function go(page: number): void {
  if (page < 1 || page > pages.value || page === props.page) return;
  emit('update:page', page);
}
</script>

<template>
  <div class="mt-4 flex flex-wrap items-center justify-between gap-3 font-mono text-xs text-text-muted">
    <p class="tabular-nums">
      {{ first }}–{{ last }} of {{ total }} {{ noun ?? 'rows' }}
    </p>
    <div class="flex items-center gap-2">
      <button
        type="button"
        class="rounded border border-border px-3 py-1 uppercase tracking-widest hover:border-amber hover:text-amber-text disabled:cursor-not-allowed disabled:opacity-40"
        :disabled="page <= 1"
        @click="go(page - 1)"
      >
        Prev
      </button>
      <span class="tabular-nums">Page {{ page }} / {{ pages }}</span>
      <button
        type="button"
        class="rounded border border-border px-3 py-1 uppercase tracking-widest hover:border-amber hover:text-amber-text disabled:cursor-not-allowed disabled:opacity-40"
        :disabled="page >= pages"
        @click="go(page + 1)"
      >
        Next
      </button>
    </div>
  </div>
</template>
