<script setup lang="ts">
import { computed, ref } from 'vue';
import { useAsync } from '@auth-template/shared/vue';
import type { ReferralSummary } from '@auth-template/shared';
import { api, errorMessage } from '../../lib/api';
import { formatDate, formatMoney } from '../../lib/format';
import { refreshBalance } from '../../stores/session';

const summary = useAsync(() => api.get<ReferralSummary>('/referrals/summary'));

const copied = ref(false);
const busy = ref(false);
const error = ref('');
const notice = ref('');

const program = computed(() => summary.data.value?.program);
const shareUrl = computed(() => summary.data.value?.shareUrl ?? '');
const attributions = computed(() => summary.data.value?.attributions ?? []);
const credited = computed(
  () => attributions.value.filter((a) => a.status === 'credited').length,
);
const cap = computed(() => program.value?.perUserCap ?? null);

async function copyLink(): Promise<void> {
  if (!shareUrl.value) return;
  await navigator.clipboard.writeText(shareUrl.value);
  copied.value = true;
  setTimeout(() => {
    copied.value = false;
  }, 2000);
}

async function regenerate(): Promise<void> {
  if (!window.confirm('Generate a new invite code? The old link stops working.')) return;
  busy.value = true;
  error.value = '';
  try {
    await api.post('/referrals/regenerate-code');
    notice.value = 'New invite code ready.';
    await summary.run();
  } catch (e) {
    error.value = errorMessage(e);
  } finally {
    busy.value = false;
  }
}

async function redeemPerk(): Promise<void> {
  busy.value = true;
  error.value = '';
  try {
    const result = await api.post<{ days: number; planCode: string }>('/referrals/redeem-perk');
    notice.value = `${result.days} days of ${result.planCode} added.`;
    await refreshBalance();
  } catch (e) {
    error.value = errorMessage(e);
  } finally {
    busy.value = false;
  }
}

function statusClass(status: string): string {
  return status === 'credited' ? 'credit' : status === 'voided' ? 'debit' : '';
}
</script>

<template>
  <div>
    <div class="app-page-head">
      <div class="titles">
        <div class="app-breadcrumb">Account / Invites</div>
        <h1 class="app-h1">Invites</h1>
        <p v-if="program" class="app-sub">
          When a friend joins on a paid plan, you earn
          {{ formatMoney(program.creditAmountCents) }} after {{ program.holdDays }} days.
          <template v-if="program.refereeRewardCents > 0">
            They get {{ formatMoney(program.refereeRewardCents) }}.
          </template>
        </p>
        <p v-else class="app-sub">Invite friends and earn credit when they subscribe.</p>
      </div>
    </div>

    <div class="credits-top">
      <div class="invite-card">
        <div class="k">Your invite link</div>
        <div v-if="shareUrl" class="code">
          {{ shareUrl }}
          <button type="button" @click="copyLink">{{ copied ? 'Copied' : 'Copy' }}</button>
        </div>
        <p v-else class="panel-copy">Your invite link is being prepared.</p>
        <div class="balance-actions">
          <button class="btn btn-ghost" type="button" :disabled="busy" @click="regenerate">
            New code
          </button>
          <button
            v-if="program && program.perkDaysPerCredit > 0"
            class="btn btn-ghost"
            type="button"
            :disabled="busy"
            @click="redeemPerk"
          >
            Redeem {{ program.perkDaysPerCredit }} days
          </button>
        </div>
        <p v-if="notice" class="saved-note" role="status">{{ notice }}</p>
        <p v-if="error" class="form-error" role="alert">{{ error }}</p>
      </div>

      <div class="panel">
        <div class="panel-head">
          <span class="t">Who's joined</span>
          <span class="link">
            {{ credited }} credited<template v-if="cap"> · cap {{ cap }}</template>
          </span>
        </div>
        <table v-if="attributions.length" class="app-table">
          <thead>
            <tr>
              <th>Status</th>
              <th>Joined</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in attributions" :key="row.id">
              <td>
                <span class="type-pill" :class="statusClass(row.status)">{{ row.status }}</span>
              </td>
              <td class="date">{{ formatDate(row.signedUpAt ?? row.createdAt) }}</td>
            </tr>
          </tbody>
        </table>
        <div v-else class="empty-state">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.3">
            <circle cx="12" cy="12" r="9" />
            <path d="M12 7v5l3 2" />
          </svg>
          <p>Nobody yet</p>
          <span>Your invite credit starts the moment someone subscribes.</span>
        </div>
      </div>
    </div>

    <div v-if="program" class="panel" style="margin-top: 8px">
      <div class="panel-head"><span class="t">Programme terms</span></div>
      <div class="panel-body">
        <p class="panel-copy">
          Credit matures after {{ program.holdDays }} days
          <template v-if="program.creditExpiryDays">
            and expires {{ program.creditExpiryDays }} days after it becomes payable.
          </template>
          <template v-else> and does not expire.</template>
          <template v-if="program.globalCap">
            The programme stops after {{ program.globalCap }} credited invites.
          </template>
        </p>
      </div>
    </div>
  </div>
</template>
