<script setup lang="ts">
import { computed, ref } from 'vue';
import type { Page } from '@auth-template/shared';
import { api, ApiFailure } from '../lib/api';
import { usePagedQuery } from '../lib/paged';
import { withStepUp } from '../lib/stepUp';
import { confirmAction } from '../lib/confirm';
import Pager from '../components/Pager.vue';

interface Payment {
  id: string;
  userId: string;
  amountCents: number;
  status: 'succeeded' | 'failed' | 'paid' | 'partially_refunded' | 'refunded' | 'pending';
  refundedCents?: number;
  createdAt: string;
}

const { q, page, pageSize, data, error, pending, load } = usePagedQuery<Payment>(
  ({ q: search, page: current, pageSize: size }) => {
    const params = new URLSearchParams({ q: search, page: String(current), pageSize: String(size) });
    return api.get<Page<Payment>>(`/payments?${params.toString()}`);
  },
);

const rows = computed(() => data.value?.items ?? []);
const actionError = ref('');
const busyId = ref<string | null>(null);

const statusStyle: Record<string, string> = {
  succeeded: 'bg-success',
  paid: 'bg-success',
  failed: 'bg-danger',
  refunded: 'bg-text-muted',
  partially_refunded: 'bg-amber',
  pending: 'bg-amber',
};

// The webhook stores successful charges as `paid`; `succeeded` is kept for older rows.
const refundable = new Set<string>(['succeeded', 'paid', 'partially_refunded']);

function formatAmount(cents: number): string {
  return (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
}

async function retry(id: string): Promise<void> {
  if (!(await confirmAction('Retry this failed payment?'))) return;
  actionError.value = '';
  busyId.value = id;
  try {
    await withStepUp(() => api.post(`/payments/${id}/retry`));
    await load();
  } catch (e) {
    actionError.value = e instanceof ApiFailure ? e.message : 'Something went wrong.';
  } finally {
    busyId.value = null;
  }
}

async function refund(id: string): Promise<void> {
  const result = await confirmAction({
    title: 'Refund payment',
    message: 'Refund this payment in full? This cannot be undone.',
    confirmWord: 'REFUND',
    confirmLabel: 'Refund',
    reasonLabel: 'Refund reason',
  });
  if (!result) return;
  actionError.value = '';
  busyId.value = id;
  try {
    await withStepUp(() => api.post(`/payments/${id}/refund`, { reason: result.reason }));
    await load();
  } catch (e) {
    actionError.value = e instanceof ApiFailure ? e.message : 'Something went wrong.';
  } finally {
    busyId.value = null;
  }
}
</script>

<template>
  <div>
    <div class="mb-6 flex flex-wrap items-center justify-between gap-3">
      <div class="flex items-center gap-2 font-mono text-xs uppercase tracking-widest text-text-muted">
        <span class="h-1.5 w-1.5 rounded-full bg-amber" />
        PAY — Payments
      </div>
      <label class="flex items-center gap-2">
        <span class="sr-only">Search payments</span>
        <input
          v-model="q"
          type="text"
          placeholder="Search payments"
          class="w-64 rounded border border-border bg-panel px-3 py-1.5 text-sm text-text placeholder:text-text-muted focus:border-amber"
        />
      </label>
    </div>

    <p v-if="error" role="alert" class="mb-4 text-sm text-danger">{{ error }}</p>
    <p v-if="actionError" role="alert" class="mb-4 text-sm text-danger">{{ actionError }}</p>

    <div class="overflow-x-auto rounded border border-border">
      <table class="w-full min-w-[640px] border-collapse text-sm" :aria-busy="pending">
        <thead>
          <tr class="border-b border-border bg-panel font-mono text-xs uppercase tracking-widest text-text-muted">
            <th class="px-4 py-2.5 text-left font-medium">User ID</th>
            <th class="px-4 py-2.5 text-right font-medium">Amount</th>
            <th class="px-4 py-2.5 text-left font-medium">Status</th>
            <th class="px-4 py-2.5 text-left font-medium">Date</th>
            <th class="px-4 py-2.5 text-right font-medium">Action</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="pending">
            <td colspan="5" class="bg-panel px-4 py-8 text-center text-sm text-text-muted">Loading payments…</td>
          </tr>
          <tr v-else-if="rows.length === 0">
            <td colspan="5" class="bg-panel px-4 py-8 text-center text-sm text-text-muted">
              {{ q ? 'No payments match your search.' : 'No payments yet.' }}
            </td>
          </tr>
          <template v-else>
            <tr v-for="payment in rows" :key="payment.id" class="border-b border-border bg-panel last:border-b-0">
              <td class="px-4 py-2.5 font-mono text-xs text-text">{{ payment.userId }}</td>
              <td class="px-4 py-2.5 text-right font-mono tabular-nums text-text">
                {{ formatAmount(payment.amountCents) }}
              </td>
              <td class="px-4 py-2.5">
                <span class="inline-flex items-center gap-1.5 font-mono text-xs uppercase text-text-muted">
                  <span class="h-1.5 w-1.5 rounded-full" :class="statusStyle[payment.status] ?? 'bg-text-muted'" />
                  {{ payment.status }}
                </span>
              </td>
              <td class="px-4 py-2.5 font-mono tabular-nums text-text-muted">{{ payment.createdAt.slice(0, 10) }}</td>
              <td class="px-4 py-2.5 text-right">
                <button
                  v-if="payment.status === 'failed'"
                  type="button"
                  :disabled="busyId === payment.id"
                  class="rounded border border-border px-2.5 py-1 font-mono text-xs uppercase tracking-wide text-amber-text hover:border-amber disabled:opacity-50"
                  @click="retry(payment.id)"
                >
                  Retry
                </button>
                <button
                  v-else-if="refundable.has(payment.status)"
                  type="button"
                  :disabled="busyId === payment.id"
                  class="rounded border border-border px-2.5 py-1 font-mono text-xs uppercase tracking-wide text-danger hover:border-danger disabled:opacity-50"
                  @click="refund(payment.id)"
                >
                  Refund
                </button>
                <span v-else class="font-mono text-xs text-text-muted">—</span>
              </td>
            </tr>
          </template>
        </tbody>
      </table>
    </div>

    <Pager
      :page="page"
      :page-size="pageSize"
      :total="data?.total ?? 0"
      noun="payments"
      @update:page="page = $event"
    />
  </div>
</template>
