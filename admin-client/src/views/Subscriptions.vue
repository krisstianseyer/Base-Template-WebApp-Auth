<script setup lang="ts">
import { computed, ref } from 'vue';
import type { AdminUserRow, Page } from '@auth-template/shared';
import { api, ApiFailure } from '../lib/api';
import { usePagedQuery } from '../lib/paged';
import { withStepUp } from '../lib/stepUp';
import { confirmAction, type ConfirmOptions } from '../lib/confirm';
import Pager from '../components/Pager.vue';

interface Sub {
  id: string;
  planCode: string;
  status: string;
}

interface UserDetail {
  user: { id: string; username: string };
  subscriptions: Sub[];
}

type PlanCode = 'free' | 'pro' | 'business';

const { q, page, pageSize, data, error, pending, load } = usePagedQuery<AdminUserRow>(
  ({ q: search, page: current, pageSize: size }) => {
    const params = new URLSearchParams({ q: search, page: String(current), pageSize: String(size) });
    return api.get<Page<AdminUserRow>>(`/users?${params.toString()}`);
  },
);

const rows = computed(() => data.value?.items ?? []);
const selectedUserId = ref<string | null>(null);
const detail = ref<UserDetail | null>(null);
const detailError = ref('');
const detailPending = ref(false);
const actionError = ref('');
const compUntil = ref('');
const compPlan = ref<'pro' | 'business'>('pro');
const tierDraft = ref<Record<string, string>>({});

const statusStyle: Record<string, string> = {
  active: 'bg-success',
  trialing: 'bg-success',
  paused: 'bg-amber',
  past_due: 'bg-amber',
  canceled: 'bg-danger',
  comped: 'bg-text-muted',
};
const dotFor = (status: string) => statusStyle[status] ?? 'bg-text-muted';

function planOf(value: string): PlanCode {
  return value === 'free' || value === 'business' ? value : 'pro';
}

async function select(id: string): Promise<void> {
  selectedUserId.value = id;
  detail.value = null;
  detailError.value = '';
  detailPending.value = true;
  actionError.value = '';
  try {
    detail.value = await api.get<UserDetail>(`/users/${id}`);
    tierDraft.value = {};
    for (const sub of detail.value.subscriptions) {
      tierDraft.value[sub.id] = planOf(sub.planCode);
    }
  } catch (e) {
    detailError.value = e instanceof ApiFailure ? e.message : 'Something went wrong.';
  } finally {
    detailPending.value = false;
  }
}

async function act(
  action: string,
  label: string,
  opts: { confirmWord?: string; reasonLabel?: string; body?: Record<string, unknown> } = {},
): Promise<void> {
  if (!selectedUserId.value || !detail.value) return;
  const username = detail.value.user.username;
  const options: ConfirmOptions = { message: `${label} for ${username}?` };
  if (opts.confirmWord) {
    options.confirmWord = opts.confirmWord;
    options.confirmLabel = label;
  }
  if (opts.reasonLabel) options.reasonLabel = opts.reasonLabel;
  const confirmed = await confirmAction(options);
  if (!confirmed) return;
  actionError.value = '';
  const userId = selectedUserId.value;
  const body = { ...(opts.body ?? {}), ...(confirmed.reason ? { reason: confirmed.reason } : {}) };
  try {
    await withStepUp(() => api.post(`/users/${userId}/subscription/${action}`, body));
    await Promise.all([load(), select(userId)]);
  } catch (e) {
    actionError.value = e instanceof ApiFailure ? e.message : 'Something went wrong.';
  }
}

async function changeTier(sub: Sub): Promise<void> {
  const planCode = planOf(tierDraft.value[sub.id] ?? 'pro');
  if (!(await confirmAction(`Change this subscription to ${planCode}?`))) return;
  if (!selectedUserId.value) return;
  actionError.value = '';
  const userId = selectedUserId.value;
  try {
    await withStepUp(() => api.post(`/users/${userId}/subscription/change-tier`, { planCode }));
    await Promise.all([load(), select(userId)]);
  } catch (e) {
    actionError.value = e instanceof ApiFailure ? e.message : 'Something went wrong.';
  }
}

async function comp(): Promise<void> {
  if (!selectedUserId.value || !detail.value) return;
  if (!compUntil.value) {
    actionError.value = 'Choose an end date for the comp.';
    return;
  }
  const username = detail.value.user.username;
  const confirmed = await confirmAction({
    message: `Comp ${username}'s subscription through ${compUntil.value}?`,
    confirmWord: 'COMP',
    confirmLabel: 'Comp subscription',
    reasonLabel: 'Comp reason',
  });
  if (!confirmed) return;
  actionError.value = '';
  const userId = selectedUserId.value;
  try {
    await withStepUp(() =>
      api.post(`/users/${userId}/subscription/comp`, {
        until: new Date(compUntil.value).toISOString(),
        planCode: compPlan.value,
        reason: confirmed.reason,
      }),
    );
    await Promise.all([load(), select(userId)]);
  } catch (e) {
    actionError.value = e instanceof ApiFailure ? e.message : 'Something went wrong.';
  }
}
</script>

<template>
  <div>
    <div class="mb-6 flex flex-wrap items-center justify-between gap-3">
      <div class="flex items-center gap-2 font-mono text-xs uppercase tracking-widest text-text-muted">
        <span class="h-1.5 w-1.5 rounded-full bg-amber" />
        SUB — Subscriptions
      </div>
      <label class="flex items-center gap-2">
        <span class="sr-only">Search subscriptions by username</span>
        <input
          v-model="q"
          type="text"
          placeholder="Search by username"
          class="w-64 rounded border border-border bg-panel px-3 py-1.5 text-sm text-text placeholder:text-text-muted focus:border-amber"
        />
      </label>
    </div>

    <p v-if="error" role="alert" class="mb-4 text-sm text-danger">{{ error }}</p>

    <div class="grid grid-cols-1 gap-4 lg:grid-cols-[1fr_360px]">
      <div class="overflow-x-auto rounded border border-border">
        <table class="w-full min-w-[400px] border-collapse text-sm" :aria-busy="pending">
          <thead>
            <tr class="border-b border-border bg-panel font-mono text-xs uppercase tracking-widest text-text-muted">
              <th class="px-4 py-2.5 text-left font-medium">User</th>
              <th class="px-4 py-2.5 text-left font-medium">Status</th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="pending">
              <td colspan="2" class="bg-panel px-4 py-8 text-center text-sm text-text-muted">Loading users…</td>
            </tr>
            <tr v-else-if="rows.length === 0">
              <td colspan="2" class="bg-panel px-4 py-8 text-center text-sm text-text-muted">
                {{ q ? 'No users match your search.' : 'No users yet.' }}
              </td>
            </tr>
            <template v-else>
              <tr
                v-for="user in rows"
                :key="user.id"
                class="cursor-pointer border-b border-border bg-panel last:border-b-0 hover:bg-panel-raised"
                :class="selectedUserId === user.id ? 'bg-panel-raised' : ''"
                tabindex="0"
                @click="select(user.id)"
                @keydown.enter.prevent="select(user.id)"
              >
                <td class="px-4 py-2.5 text-text">{{ user.username }}</td>
                <td class="px-4 py-2.5 font-mono text-xs uppercase text-text-muted">{{ user.status }}</td>
              </tr>
            </template>
          </tbody>
        </table>
      </div>

      <div class="rounded border border-border bg-panel p-5">
        <template v-if="selectedUserId">
          <p v-if="detailPending" class="text-sm text-text-muted">Loading subscription…</p>
          <p v-else-if="detailError" role="alert" class="text-sm text-danger">{{ detailError }}</p>
          <template v-else-if="detail">
            <p class="font-mono text-sm text-text">{{ detail.user.username }}</p>
            <p v-if="actionError" role="alert" class="mt-3 text-sm text-danger">{{ actionError }}</p>

            <div v-if="detail.subscriptions.length === 0" class="mt-4 text-sm text-text-muted">
              No subscriptions on this account.
            </div>

            <div
              v-for="sub in detail.subscriptions"
              :key="sub.id"
              class="mt-4 border-t border-border pt-4 first:border-t-0 first:pt-0"
            >
              <p class="font-mono text-xs uppercase tracking-widest text-text-muted">
                <span class="inline-flex items-center gap-1.5">
                  <span class="h-1.5 w-1.5 rounded-full" :class="dotFor(sub.status)" />
                  {{ sub.planCode }} · {{ sub.status }}
                </span>
              </p>

              <div class="mt-3 flex flex-col gap-2">
                <button
                  type="button"
                  class="rounded border border-border px-3 py-2 text-left text-sm text-text hover:border-amber"
                  @click="
                    act(
                      sub.status === 'paused' ? 'reactivate' : 'pause',
                      sub.status === 'paused' ? 'Resume subscription' : 'Pause subscription',
                    )
                  "
                >
                  {{ sub.status === 'paused' ? 'Resume subscription' : 'Pause subscription' }}
                </button>
                <button
                  v-if="sub.status !== 'canceled'"
                  type="button"
                  class="rounded border border-border px-3 py-2 text-left text-sm text-text hover:border-amber"
                  @click="
                    act('cancel', 'Cancel subscription', {
                      confirmWord: 'CANCEL',
                      reasonLabel: 'Cancellation reason',
                    })
                  "
                >
                  Cancel subscription
                </button>
                <button
                  v-else
                  type="button"
                  class="rounded border border-border px-3 py-2 text-left text-sm text-text hover:border-amber"
                  @click="act('reactivate', 'Reactivate subscription')"
                >
                  Reactivate subscription
                </button>

                <div class="mt-2 flex flex-wrap items-end gap-2">
                  <label class="flex flex-col gap-1">
                    <span class="font-mono text-[10px] uppercase tracking-widest text-text-muted">Tier</span>
                    <select
                      v-model="tierDraft[sub.id]"
                      class="rounded border border-border bg-bg px-2 py-1 text-sm text-text focus:border-amber"
                    >
                      <option value="free">free</option>
                      <option value="pro">pro</option>
                      <option value="business">business</option>
                    </select>
                  </label>
                  <button
                    type="button"
                    class="rounded border border-border px-2 py-1 text-xs text-text hover:border-amber"
                    @click="changeTier(sub)"
                  >
                    Change tier
                  </button>
                </div>

                <div class="mt-2 flex flex-wrap items-end gap-2 border-t border-border pt-3">
                  <label class="flex flex-col gap-1">
                    <span class="font-mono text-[10px] uppercase tracking-widest text-text-muted">Comp until</span>
                    <input
                      v-model="compUntil"
                      type="date"
                      class="rounded border border-border bg-bg px-2 py-1 text-sm text-text focus:border-amber"
                    />
                  </label>
                  <label class="flex flex-col gap-1">
                    <span class="font-mono text-[10px] uppercase tracking-widest text-text-muted">Plan</span>
                    <select
                      v-model="compPlan"
                      class="rounded border border-border bg-bg px-2 py-1 text-sm text-text focus:border-amber"
                    >
                      <option value="pro">pro</option>
                      <option value="business">business</option>
                    </select>
                  </label>
                  <button
                    type="button"
                    class="rounded border border-amber px-2 py-1 text-xs text-amber-text hover:bg-amber hover:text-accent-ink"
                    @click="comp"
                  >
                    Comp
                  </button>
                </div>
              </div>
            </div>
          </template>
        </template>
        <p v-else class="text-sm text-text-muted">Select a user from the list to view subscription controls.</p>
      </div>
    </div>

    <Pager
      :page="page"
      :page-size="pageSize"
      :total="data?.total ?? 0"
      noun="users"
      @update:page="page = $event"
    />
  </div>
</template>
