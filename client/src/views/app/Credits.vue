<script setup lang="ts">
import { computed, ref } from 'vue';
import { useAsync } from '@auth-template/shared/vue';
import type { CreditBalance, CreditLedgerEntry, ReferralSummary } from '@auth-template/shared';
import { api, errorMessage } from '../../lib/api';
import { formatDate, formatMoney } from '../../lib/format';
import { refreshBalance, session } from '../../stores/session';

const balance = useAsync(() => api.get<{ balance: CreditBalance }>('/referrals/balance'));
const ledger = useAsync(() => api.get<{ entries: CreditLedgerEntry[] }>('/referrals/ledger'));
const referrals = useAsync(() => api.get<ReferralSummary>('/referrals/summary'));

const redeeming = ref(false);
const notice = ref('');
const error = ref('');

const current = computed(() => balance.data.value?.balance ?? session.balance);
const program = computed(() => referrals.data.value?.program);
const canRedeemPerk = computed(
  () => !!program.value && program.value.perkDaysPerCredit > 0 && (current.value?.payableCents ?? 0) > 0,
);

function signed(cents: number): string {
  return `${cents < 0 ? '−' : '+'}${formatMoney(Math.abs(cents))}`;
}

function label(entry: CreditLedgerEntry): string {
  const reason = entry.reason?.trim();
  if (reason) return reason;
  return entry.type.replaceAll('_', ' ');
}

async function redeemPerk(): Promise<void> {
  redeeming.value = true;
  notice.value = '';
  error.value = '';
  try {
    const result = await api.post<{ days: number; planCode: string }>('/referrals/redeem-perk');
    notice.value = `${result.days} days of ${result.planCode} added to your account.`;
    await refreshBalance();
    await Promise.all([balance.run(), ledger.run()]);
  } catch (e) {
    error.value = errorMessage(e);
  } finally {
    redeeming.value = false;
  }
}
</script>

<template>
  <div>
    <div class="app-page-head">
      <div class="titles">
        <div class="app-breadcrumb">Account / Credits</div>
        <h1 class="app-h1">Credits</h1>
        <p class="app-sub">Credit is applied to entries and subscriptions before your card is charged.</p>
      </div>
      <div class="tools">
        <RouterLink class="btn btn-ghost" to="/app/referrals">Earn credit</RouterLink>
      </div>
    </div>

    <div class="credits-top">
      <div class="balance-card">
        <div class="k">Available balance</div>
        <div class="big">{{ formatMoney(current?.payableCents ?? 0) }} <small>USD</small></div>
        <div class="m">
          {{ formatMoney(current?.pendingCents ?? 0) }} pending ·
          {{ formatMoney(current?.paidCents ?? 0) }} applied
        </div>
        <div v-if="canRedeemPerk" class="balance-actions">
          <button class="btn btn-red" type="button" :disabled="redeeming" @click="redeemPerk">
            {{ redeeming ? 'Redeeming…' : `Redeem ${program?.perkDaysPerCredit} days of ${program?.perkPlanCode}` }}
          </button>
        </div>
        <p v-if="notice" class="saved-note" role="status">{{ notice }}</p>
        <p v-if="error" class="form-error" role="alert">{{ error }}</p>
      </div>

      <div class="invite-card">
        <div class="k">Invite credit</div>
        <div v-if="referrals.data.value?.shareUrl" class="code">
          {{ referrals.data.value.code }}
          <RouterLink to="/app/referrals">Share</RouterLink>
        </div>
        <p v-else class="panel-copy">Your invite code appears after your first sign-in.</p>
        <p v-if="program">
          Every friend who joins on a paid plan earns you
          {{ formatMoney(program.creditAmountCents) }} after {{ program.holdDays }} days.
        </p>
      </div>
    </div>

    <div class="panel" style="margin-top: 8px">
      <div class="panel-head">
        <span class="t">Credit history</span>
        <RouterLink class="link" to="/app/referrals">Referral detail</RouterLink>
      </div>
      <p v-if="ledger.error.value" class="panel-body form-error">{{ ledger.error.value }}</p>
      <table v-else class="app-table">
        <thead>
          <tr>
            <th>Date</th>
            <th>Type</th>
            <th>Description</th>
            <th style="text-align: right">Amount</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="entry in ledger.data.value?.entries ?? []" :key="entry.id">
            <td class="date">{{ formatDate(entry.createdAt) }}</td>
            <td>
              <span class="type-pill" :class="entry.amountCents < 0 ? 'debit' : 'credit'">
                {{ entry.status }}
              </span>
            </td>
            <td>{{ label(entry) }}</td>
            <td class="num" :class="entry.amountCents < 0 ? 'amount neg' : 'amount pos'">
              {{ signed(entry.amountCents) }}
            </td>
          </tr>
          <tr v-if="(ledger.data.value?.entries.length ?? 0) === 0">
            <td colspan="4">No credit activity yet.</td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>
