<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue';
import type { Page } from '@auth-template/shared';
import { api, ApiFailure } from '../lib/api';
import { usePagedQuery } from '../lib/paged';
import { withStepUp } from '../lib/stepUp';
import { confirmAction } from '../lib/confirm';
import Pager from '../components/Pager.vue';

interface CreditEntry {
  id: string;
  userId: string;
  amountCents: number;
  type: 'grant' | 'revoke' | 'comp-grant' | 'comp-revoke' | 'referral';
  status: 'pending' | 'payable' | 'paid' | 'voided';
  reason: string;
  createdAt: string;
}

type CreditAction = 'grant' | 'revoke' | 'comp-grant' | 'comp-revoke';

const { q, page, pageSize, data, error, pending, load } = usePagedQuery<CreditEntry>(
  ({ q: search, page: current, pageSize: size }) => {
    const params = new URLSearchParams({ q: search, page: String(current), pageSize: String(size) });
    return api.get<Page<CreditEntry>>(`/credits?${params.toString()}`);
  },
);

const rows = computed(() => data.value?.items ?? []);
// Ledger rows use the schema's type names; the legacy short names stay for old rows.
const negativeTypes = new Set<string>([
  'revoke',
  'comp-revoke',
  'admin_revoke',
  'comp_revoke',
  'comp_burn',
]);

function formatAmount(entry: CreditEntry): string {
  const sign = negativeTypes.has(entry.type) ? '−' : '+';
  return `${sign}${(entry.amountCents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' })}`;
}

const showGrantForm = ref(false);
const grantUserId = ref('');
const grantType = ref<CreditAction>('grant');
const grantAmount = ref('');
const grantReason = ref('');
const grantPlanCode = ref<'pro' | 'business' | ''>('');
const grantError = ref('');
const grantPending = ref(false);

/**
 * Credit rows are keyed by user id, and asking an admin to paste a raw UUID was
 * the last place in the console that expected one. This is a type-ahead over the
 * existing admin user search; a pasted UUID still works for scripted use.
 */
interface UserOption {
  id: string;
  username: string;
  email: string | null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const userQuery = ref('');
const userOptions = ref<UserOption[]>([]);
const userOpen = ref(false);
const userSearching = ref(false);
const selectedUser = ref<UserOption | null>(null);
let searchTimer: ReturnType<typeof setTimeout> | null = null;

function userLabel(u: UserOption): string {
  return u.username;
}

function onUserInput(): void {
  selectedUser.value = null;
  const text = userQuery.value.trim();
  if (UUID_RE.test(text)) {
    grantUserId.value = text;
    userOptions.value = [];
    userOpen.value = false;
    return;
  }
  grantUserId.value = '';
  if (searchTimer) clearTimeout(searchTimer);
  if (text.length < 2) {
    userOptions.value = [];
    userOpen.value = false;
    return;
  }
  searchTimer = setTimeout(() => void searchUsers(text), 250);
}

async function searchUsers(text: string): Promise<void> {
  userSearching.value = true;
  try {
    const params = new URLSearchParams({ q: text, page: '1', pageSize: '6' });
    const res = await api.get<Page<UserOption>>(`/users?${params.toString()}`);
    // A newer keystroke may have landed while this request was in flight.
    if (userQuery.value.trim() !== text) return;
    userOptions.value = res.items;
    userOpen.value = res.items.length > 0;
  } catch {
    userOptions.value = [];
    userOpen.value = false;
  } finally {
    userSearching.value = false;
  }
}

function chooseUser(u: UserOption): void {
  selectedUser.value = u;
  grantUserId.value = u.id;
  userQuery.value = userLabel(u);
  userOptions.value = [];
  userOpen.value = false;
}

function resetUserPicker(): void {
  selectedUser.value = null;
  userQuery.value = '';
  userOptions.value = [];
  userOpen.value = false;
}

onBeforeUnmount(() => {
  if (searchTimer) clearTimeout(searchTimer);
});

async function submitGrant(): Promise<void> {
  grantError.value = '';
  const amountCents = Math.round(parseFloat(grantAmount.value) * 100);
  if (!grantUserId.value.trim() || !Number.isFinite(amountCents) || amountCents <= 0 || !grantReason.value.trim()) {
    grantError.value = 'Pick a user (search or paste their UUID), a positive dollar amount, and a reason.';
    return;
  }

  if (grantType.value === 'revoke') {
    const confirmed = await confirmAction({
      message: `Revoke ${(amountCents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' })} of credit from this user?`,
      confirmWord: 'REVOKE',
      confirmLabel: 'Revoke credit',
    });
    if (!confirmed) return;
  }
  if (grantType.value === 'comp-grant' || grantType.value === 'comp-revoke') {
    const confirmed = await confirmAction({
      message: `Apply a ${grantType.value === 'comp-grant' ? 'comp grant' : 'comp revoke'} of ${(amountCents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' })}?`,
      confirmWord: 'COMP',
      confirmLabel: grantType.value === 'comp-grant' ? 'Comp grant' : 'Comp revoke',
    });
    if (!confirmed) return;
  }

  grantPending.value = true;
  const body: Record<string, unknown> = { amountCents, reason: grantReason.value.trim() };
  if (grantType.value.startsWith('comp') && grantPlanCode.value) body.planCode = grantPlanCode.value;
  try {
    await withStepUp(() => api.post(`/users/${grantUserId.value.trim()}/credit/${grantType.value}`, body));
    await load();
    showGrantForm.value = false;
    grantUserId.value = '';
    resetUserPicker();
    grantAmount.value = '';
    grantReason.value = '';
    grantPlanCode.value = '';
  } catch (e) {
    grantError.value = e instanceof ApiFailure ? e.message : 'Something went wrong.';
  } finally {
    grantPending.value = false;
  }
}
</script>

<template>
  <div>
    <div class="mb-6 flex flex-wrap items-center justify-between gap-3">
      <div class="flex items-center gap-2 font-mono text-xs uppercase tracking-widest text-text-muted">
        <span class="h-1.5 w-1.5 rounded-full bg-amber" />
        CRD — Credits
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <label class="flex items-center gap-2">
          <span class="sr-only">Search credit ledger by user id or reason</span>
          <input
            v-model="q"
            type="text"
            placeholder="Search by user id or reason"
            class="w-56 rounded border border-border bg-panel px-3 py-1.5 text-sm text-text placeholder:text-text-muted focus:border-amber"
          />
        </label>
        <button
          type="button"
          class="rounded border border-border px-3 py-1.5 font-mono text-xs uppercase tracking-widest text-amber-text hover:border-amber"
          @click="showGrantForm = !showGrantForm"
        >
          Grant / revoke credit
        </button>
      </div>
    </div>

    <p v-if="error" role="alert" class="mb-4 text-sm text-danger">{{ error }}</p>

    <div v-if="showGrantForm" class="mb-6 rounded border border-border bg-panel p-5">
      <form
        class="grid grid-cols-1 gap-4 sm:grid-cols-[1fr_1fr_1fr_2fr_auto] sm:items-end"
        @submit.prevent="submitGrant"
      >
        <label class="relative flex flex-col gap-1">
          <span class="font-mono text-xs uppercase tracking-widest text-text-muted">User</span>
          <input
            v-model="userQuery"
            type="text"
            role="combobox"
            aria-autocomplete="list"
            :aria-expanded="userOpen"
            aria-controls="credit-user-options"
            placeholder="Search username or email, or paste a UUID"
            required
            class="rounded border border-border bg-bg px-3 py-1.5 text-sm text-text placeholder:text-text-muted focus:border-amber"
            @input="onUserInput"
            @focus="userOpen = userOptions.length > 0"
            @blur="userOpen = false"
          />
          <span v-if="selectedUser" class="font-mono text-xs text-text-muted">
            {{ grantUserId }}
          </span>
          <span v-else-if="grantUserId" class="font-mono text-xs text-text-muted">Pasted UUID</span>
          <span v-else-if="userSearching" class="font-mono text-xs text-text-muted">Searching…</span>
          <ul
            v-if="userOpen && userOptions.length"
            id="credit-user-options"
            role="listbox"
            class="absolute top-full z-20 mt-1 w-full overflow-hidden rounded border border-border bg-panel shadow-lg"
          >
            <li v-for="u in userOptions" :key="u.id" role="option" :aria-selected="false">
              <button
                type="button"
                class="flex w-full items-baseline gap-2 px-3 py-2 text-left text-sm text-text hover:bg-panel-raised"
                @mousedown.prevent="chooseUser(u)"
              >
                <span class="font-medium">{{ u.username }}</span>
                <span class="truncate font-mono text-xs text-text-muted">{{ u.email ?? 'no primary email' }}</span>
              </button>
            </li>
          </ul>
        </label>
        <label class="flex flex-col gap-1">
          <span class="font-mono text-xs uppercase tracking-widest text-text-muted">Type</span>
          <select
            v-model="grantType"
            class="rounded border border-border bg-bg px-3 py-1.5 text-sm text-text focus:border-amber"
          >
            <option value="grant">grant</option>
            <option value="revoke">revoke</option>
            <option value="comp-grant">comp-grant</option>
            <option value="comp-revoke">comp-revoke</option>
          </select>
        </label>
        <label class="flex flex-col gap-1">
          <span class="font-mono text-xs uppercase tracking-widest text-text-muted">Amount (USD)</span>
          <input
            v-model="grantAmount"
            type="number"
            min="0"
            step="0.01"
            placeholder="0.00"
            required
            class="rounded border border-border bg-bg px-3 py-1.5 text-sm text-text focus:border-amber"
          />
        </label>
        <label class="flex flex-col gap-1">
          <span class="font-mono text-xs uppercase tracking-widest text-text-muted">Reason</span>
          <input
            v-model="grantReason"
            type="text"
            required
            class="rounded border border-border bg-bg px-3 py-1.5 text-sm text-text focus:border-amber"
          />
        </label>
        <button
          type="submit"
          :disabled="grantPending"
          class="rounded border border-amber px-3 py-1.5 font-mono text-xs uppercase tracking-widest text-amber-text hover:bg-amber hover:text-accent-ink disabled:opacity-50"
        >
          {{ grantPending ? 'Submitting…' : 'Submit' }}
        </button>
        <label v-if="grantType.startsWith('comp')" class="flex flex-col gap-1 sm:col-span-2">
          <span class="font-mono text-xs uppercase tracking-widest text-text-muted">Plan (comp only, optional)</span>
          <select
            v-model="grantPlanCode"
            class="rounded border border-border bg-bg px-3 py-1.5 text-sm text-text focus:border-amber"
          >
            <option value="">—</option>
            <option value="pro">pro</option>
            <option value="business">business</option>
          </select>
        </label>
        <p v-if="grantError" role="alert" class="text-sm text-danger sm:col-span-5">{{ grantError }}</p>
      </form>
    </div>

    <div class="overflow-x-auto rounded border border-border">
      <table class="w-full min-w-[640px] border-collapse text-sm" :aria-busy="pending">
        <thead>
          <tr class="border-b border-border bg-panel font-mono text-xs uppercase tracking-widest text-text-muted">
            <th class="px-4 py-2.5 text-left font-medium">User ID</th>
            <th class="px-4 py-2.5 text-right font-medium">Amount</th>
            <th class="px-4 py-2.5 text-left font-medium">Type</th>
            <th class="px-4 py-2.5 text-left font-medium">Status</th>
            <th class="px-4 py-2.5 text-left font-medium">Reason</th>
            <th class="px-4 py-2.5 text-left font-medium">Date</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="pending">
            <td colspan="6" class="bg-panel px-4 py-8 text-center text-sm text-text-muted">Loading credits…</td>
          </tr>
          <tr v-else-if="rows.length === 0">
            <td colspan="6" class="bg-panel px-4 py-8 text-center text-sm text-text-muted">
              {{ q ? 'No credit entries match your search.' : 'No credit entries yet.' }}
            </td>
          </tr>
          <template v-else>
            <tr v-for="entry in rows" :key="entry.id" class="border-b border-border bg-panel last:border-b-0">
              <td class="px-4 py-2.5 font-mono text-xs text-text">{{ entry.userId }}</td>
              <td
                class="px-4 py-2.5 text-right font-mono tabular-nums"
                :class="negativeTypes.has(entry.type) ? 'text-danger' : 'text-success'"
              >
                {{ formatAmount(entry) }}
              </td>
              <td class="px-4 py-2.5 font-mono text-xs uppercase text-text-muted">{{ entry.type }}</td>
              <td class="px-4 py-2.5 font-mono text-xs uppercase text-text-muted">{{ entry.status }}</td>
              <td class="px-4 py-2.5 text-text-muted">{{ entry.reason }}</td>
              <td class="px-4 py-2.5 font-mono tabular-nums text-text-muted">{{ entry.createdAt.slice(0, 10) }}</td>
            </tr>
          </template>
        </tbody>
      </table>
    </div>

    <Pager
      :page="page"
      :page-size="pageSize"
      :total="data?.total ?? 0"
      noun="credit entries"
      @update:page="page = $event"
    />
  </div>
</template>
