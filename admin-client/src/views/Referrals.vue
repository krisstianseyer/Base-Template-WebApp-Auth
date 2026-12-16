<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { Page } from '@auth-template/shared';
import { api, ApiFailure } from '../lib/api';
import { usePagedQuery } from '../lib/paged';
import { useAsync } from '../lib/useAsync';
import { withStepUp } from '../lib/stepUp';
import { confirmAction } from '../lib/confirm';
import Pager from '../components/Pager.vue';

interface Attribution {
  id: string;
  referrerUserId: string;
  referredUserId: string;
  status: 'pending' | 'qualified' | 'credited' | 'voided';
  createdAt: string;
}

interface ProgramConfig {
  creditAmountCents: number;
  holdDays: number;
  perUserCap: number | null;
  globalCap: number | null;
  creditExpiryDays: number | null;
  stackingAllowed: boolean;
  refereeRewardCents: number;
  perkDaysPerCredit: number;
  perkPlanCode: 'free' | 'pro' | 'business';
  qualifyingPlanIds: string[];
}

type PlanCode = 'free' | 'pro' | 'business';

interface ConfigForm {
  creditAmountDollars: string;
  holdDays: number | string;
  perUserCap: number | string;
  globalCap: number | string;
  creditExpiryDays: number | string;
  stackingAllowed: boolean;
  refereeRewardDollars: string;
  perkDaysPerCredit: number | string;
  perkPlanCode: PlanCode;
  qualifyingPlanIds: string;
}

const { q, page, pageSize, data, error, pending, load } = usePagedQuery<Attribution>(
  ({ q: search, page: current, pageSize: size }) => {
    const params = new URLSearchParams({ q: search, page: String(current), pageSize: String(size) });
    return api.get<Page<Attribution>>(`/referrals?${params.toString()}`);
  },
);

const rows = computed(() => data.value?.items ?? []);
const actionError = ref('');
const busyId = ref<string | null>(null);

const statusStyle: Record<Attribution['status'], string> = {
  pending: 'bg-amber',
  qualified: 'bg-amber',
  credited: 'bg-success',
  voided: 'bg-danger',
};

async function voidAttribution(id: string): Promise<void> {
  const confirmed = await confirmAction({
    message: 'Void this referral attribution? Any credit it produced is reversed.',
    confirmWord: 'VOID',
    confirmLabel: 'Void referral',
    reasonLabel: 'Void reason',
  });
  if (!confirmed) return;
  actionError.value = '';
  busyId.value = id;
  try {
    await withStepUp(() => api.post(`/referrals/${id}/void`, { reason: confirmed.reason }));
    await load();
  } catch (e) {
    actionError.value = e instanceof ApiFailure ? e.message : 'Something went wrong.';
  } finally {
    busyId.value = null;
  }
}

// --- Program config ---------------------------------------------------------
const config = useAsync(() => api.get<{ config: ProgramConfig | null }>('/program-config'));
const form = ref<ConfigForm>({
  creditAmountDollars: '',
  holdDays: '',
  perUserCap: '',
  globalCap: '',
  creditExpiryDays: '',
  stackingAllowed: false,
  refereeRewardDollars: '',
  perkDaysPerCredit: '',
  perkPlanCode: 'pro',
  qualifyingPlanIds: '',
});
const configError = ref('');
const configSaved = ref(false);
const configPending = ref(false);

const dollars = (cents: number): string => (cents / 100).toFixed(2);

watch(
  () => config.data.value,
  (value) => {
    const row = value?.config;
    if (!row) return;
    form.value = {
      creditAmountDollars: dollars(row.creditAmountCents),
      holdDays: row.holdDays,
      perUserCap: row.perUserCap ?? '',
      globalCap: row.globalCap ?? '',
      creditExpiryDays: row.creditExpiryDays ?? '',
      stackingAllowed: row.stackingAllowed,
      refereeRewardDollars: dollars(row.refereeRewardCents),
      perkDaysPerCredit: row.perkDaysPerCredit,
      perkPlanCode: row.perkPlanCode,
      qualifyingPlanIds: (row.qualifyingPlanIds ?? []).join('\n'),
    };
  },
  { immediate: true },
);

/** Dollars in the form, integer cents in the API. Null means "not a valid amount". */
function toCents(value: string): number | null {
  const clean = value.trim().replace(/[$,\s]/g, '');
  if (!clean) return null;
  const amount = Number(clean);
  return Number.isFinite(amount) && amount >= 0 ? Math.round(amount * 100) : null;
}

function requiredInt(value: number | string): number | null {
  if (value === '') return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
}

/** Whole number or null for "no cap / never expires"; 'invalid' blocks the save. */
function optionalInt(value: number | string): number | null | 'invalid' {
  if (value === '') return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : 'invalid';
}

async function saveConfig(): Promise<void> {
  configError.value = '';
  configSaved.value = false;
  const creditCents = toCents(form.value.creditAmountDollars);
  const refereeCents = toCents(form.value.refereeRewardDollars);
  const holdDays = requiredInt(form.value.holdDays);
  const perkDaysPerCredit = requiredInt(form.value.perkDaysPerCredit);
  const perUserCap = optionalInt(form.value.perUserCap);
  const globalCap = optionalInt(form.value.globalCap);
  const creditExpiryDays = optionalInt(form.value.creditExpiryDays);

  if (
    creditCents === null ||
    refereeCents === null ||
    holdDays === null ||
    perkDaysPerCredit === null ||
    perUserCap === 'invalid' ||
    globalCap === 'invalid' ||
    creditExpiryDays === 'invalid'
  ) {
    configError.value =
      'Enter dollar amounts for rewards, whole numbers for day counts, and leave caps empty for no cap.';
    return;
  }

  configPending.value = true;
  try {
    await withStepUp(() =>
      api.put('/program-config', {
        creditAmountCents: creditCents,
        holdDays,
        perUserCap,
        globalCap,
        creditExpiryDays,
        stackingAllowed: form.value.stackingAllowed,
        refereeRewardCents: refereeCents,
        perkDaysPerCredit,
        perkPlanCode: form.value.perkPlanCode,
        qualifyingPlanIds: form.value.qualifyingPlanIds
          .split(/[\s,]+/)
          .map((id) => id.trim())
          .filter(Boolean),
      }),
    );
    configSaved.value = true;
    await config.run();
  } catch (e) {
    configError.value = e instanceof ApiFailure ? e.message : 'Something went wrong.';
  } finally {
    configPending.value = false;
  }
}
</script>

<template>
  <div>
    <div class="mb-6 flex flex-wrap items-center justify-between gap-3">
      <div class="flex items-center gap-2 font-mono text-xs uppercase tracking-widest text-text-muted">
        <span class="h-1.5 w-1.5 rounded-full bg-amber" />
        REF — Referrals
      </div>
      <label class="flex items-center gap-2">
        <span class="sr-only">Search referrals by user id</span>
        <input
          v-model="q"
          type="text"
          placeholder="Search by user id"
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
            <th class="px-4 py-2.5 text-left font-medium">Referrer</th>
            <th class="px-4 py-2.5 text-left font-medium">Referred</th>
            <th class="px-4 py-2.5 text-left font-medium">Status</th>
            <th class="px-4 py-2.5 text-left font-medium">Date</th>
            <th class="px-4 py-2.5 text-right font-medium">Action</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="pending">
            <td colspan="5" class="bg-panel px-4 py-8 text-center text-sm text-text-muted">Loading referrals…</td>
          </tr>
          <tr v-else-if="rows.length === 0">
            <td colspan="5" class="bg-panel px-4 py-8 text-center text-sm text-text-muted">
              {{ q ? 'No referrals match your search.' : 'No referrals yet.' }}
            </td>
          </tr>
          <template v-else>
            <tr v-for="a in rows" :key="a.id" class="border-b border-border bg-panel last:border-b-0">
              <td class="px-4 py-2.5 font-mono text-xs text-text">{{ a.referrerUserId }}</td>
              <td class="px-4 py-2.5 font-mono text-xs text-text">{{ a.referredUserId }}</td>
              <td class="px-4 py-2.5">
                <span class="inline-flex items-center gap-1.5 font-mono text-xs uppercase text-text-muted">
                  <span class="h-1.5 w-1.5 rounded-full" :class="statusStyle[a.status] ?? 'bg-text-muted'" />
                  {{ a.status }}
                </span>
              </td>
              <td class="px-4 py-2.5 font-mono tabular-nums text-text-muted">{{ a.createdAt.slice(0, 10) }}</td>
              <td class="px-4 py-2.5 text-right">
                <button
                  v-if="a.status !== 'voided'"
                  type="button"
                  :disabled="busyId === a.id"
                  class="rounded border border-border px-2.5 py-1 font-mono text-xs uppercase tracking-wide text-danger hover:border-danger disabled:opacity-50"
                  @click="voidAttribution(a.id)"
                >
                  Void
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
      noun="referrals"
      @update:page="page = $event"
    />

    <div class="mt-8 rounded border border-border bg-panel p-5">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <p class="font-mono text-xs uppercase tracking-widest text-text-muted">Program config</p>
        <p v-if="config.pending.value" class="font-mono text-xs uppercase tracking-widest text-text-muted">
          Loading…
        </p>
      </div>
      <p v-if="config.error.value" role="alert" class="mt-3 text-sm text-danger">{{ config.error.value }}</p>
      <p v-else-if="config.data.value && !config.data.value.config" class="mt-3 text-sm text-text-muted">
        No program config stored yet — saving this form creates one.
      </p>

      <form v-if="!config.error.value" class="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2" @submit.prevent="saveConfig">
        <label class="flex flex-col gap-1">
          <span class="font-mono text-xs uppercase tracking-widest text-text-muted">Credit amount (USD)</span>
          <input
            v-model="form.creditAmountDollars"
            type="number"
            min="0"
            step="0.01"
            required
            class="rounded border border-border bg-bg px-2 py-1 text-sm text-text focus:border-amber"
          />
        </label>
        <label class="flex flex-col gap-1">
          <span class="font-mono text-xs uppercase tracking-widest text-text-muted">Hold days</span>
          <input
            v-model.number="form.holdDays"
            type="number"
            min="0"
            step="1"
            required
            class="rounded border border-border bg-bg px-2 py-1 text-sm text-text focus:border-amber"
          />
        </label>
        <label class="flex flex-col gap-1">
          <span class="font-mono text-xs uppercase tracking-widest text-text-muted">Credit expiry days</span>
          <input
            v-model.number="form.creditExpiryDays"
            type="number"
            min="0"
            step="1"
            placeholder="No expiry"
            class="rounded border border-border bg-bg px-2 py-1 text-sm text-text placeholder:text-text-muted focus:border-amber"
          />
        </label>
        <label class="flex flex-col gap-1">
          <span class="font-mono text-xs uppercase tracking-widest text-text-muted">Per-user cap</span>
          <input
            v-model.number="form.perUserCap"
            type="number"
            min="0"
            step="1"
            placeholder="No cap"
            class="rounded border border-border bg-bg px-2 py-1 text-sm text-text placeholder:text-text-muted focus:border-amber"
          />
        </label>
        <label class="flex flex-col gap-1">
          <span class="font-mono text-xs uppercase tracking-widest text-text-muted">Global cap</span>
          <input
            v-model.number="form.globalCap"
            type="number"
            min="0"
            step="1"
            placeholder="No cap"
            class="rounded border border-border bg-bg px-2 py-1 text-sm text-text placeholder:text-text-muted focus:border-amber"
          />
        </label>
        <label class="flex flex-col gap-1">
          <span class="font-mono text-xs uppercase tracking-widest text-text-muted">Referee reward (USD)</span>
          <input
            v-model="form.refereeRewardDollars"
            type="number"
            min="0"
            step="0.01"
            required
            class="rounded border border-border bg-bg px-2 py-1 text-sm text-text focus:border-amber"
          />
        </label>
        <label class="flex flex-col gap-1">
          <span class="font-mono text-xs uppercase tracking-widest text-text-muted">Perk days per credit</span>
          <input
            v-model.number="form.perkDaysPerCredit"
            type="number"
            min="0"
            step="1"
            required
            class="rounded border border-border bg-bg px-2 py-1 text-sm text-text focus:border-amber"
          />
        </label>
        <label class="flex flex-col gap-1">
          <span class="font-mono text-xs uppercase tracking-widest text-text-muted">Perk plan</span>
          <select
            v-model="form.perkPlanCode"
            class="rounded border border-border bg-bg px-2 py-1 text-sm text-text focus:border-amber"
          >
            <option value="free">free</option>
            <option value="pro">pro</option>
            <option value="business">business</option>
          </select>
        </label>
        <label class="flex flex-col gap-1 sm:col-span-2">
          <span class="font-mono text-xs uppercase tracking-widest text-text-muted">
            Qualifying plan IDs (one per line)
          </span>
          <textarea
            v-model="form.qualifyingPlanIds"
            rows="3"
            spellcheck="false"
            placeholder="Leave empty to accept any paid plan"
            class="rounded border border-border bg-bg px-2 py-1 font-mono text-xs text-text placeholder:text-text-muted focus:border-amber"
          />
        </label>
        <label class="flex items-center gap-2 text-xs text-text-muted sm:col-span-2">
          <input v-model="form.stackingAllowed" type="checkbox" class="h-4 w-4 rounded border-border" />
          Stacking allowed
        </label>

        <p v-if="configError" role="alert" class="text-sm text-danger sm:col-span-2">{{ configError }}</p>
        <p v-if="configSaved" class="text-sm text-success sm:col-span-2">Saved.</p>

        <button
          type="submit"
          :disabled="configPending"
          class="rounded border border-amber px-3 py-1.5 text-sm text-amber-text hover:bg-amber hover:text-accent-ink disabled:opacity-50 sm:col-span-2 sm:w-fit"
        >
          {{ configPending ? 'Saving…' : 'Save config' }}
        </button>
      </form>
    </div>
  </div>
</template>
