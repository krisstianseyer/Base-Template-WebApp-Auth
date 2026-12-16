<script setup lang="ts">
import { computed } from 'vue';
import { useAsync } from '@auth-template/shared/vue';
import type { ReferralSummary, SubscriptionSummary } from '@auth-template/shared';
import { api } from '../../lib/api';
import { formatMoney } from '../../lib/format';
import { session } from '../../stores/session';

const subscription = useAsync(() => api.get<{ subscription: SubscriptionSummary }>('/billing/subscription'));
const referrals = useAsync(() => api.get<ReferralSummary>('/referrals/summary'));

const planLabel = computed(() => {
  const code = subscription.data.value?.subscription.planCode;
  return code ? code.charAt(0).toUpperCase() + code.slice(1) : '—';
});

const credit = computed(() => formatMoney(session.balance?.payableCents ?? 0));

const invited = computed(() => referrals.data.value?.attributions.length ?? 0);
const credited = computed(
  () => referrals.data.value?.attributions.filter((a) => a.status === 'credited').length ?? 0,
);

const checklist = computed(() => [
  {
    label: 'Verify your email',
    done: !!session.user?.primaryEmailVerified,
    to: '/verify-email',
  },
  {
    label: 'Turn on two-step sign-in',
    done: false,
    to: '/app/account',
  },
  { label: 'Invite a friend', done: invited.value > 0, to: '/app/referrals' },
]);

</script>

<template>
  <div>
    <div class="app-page-head">
      <div class="titles">
        <div class="app-breadcrumb">Account / Overview</div>
        <h1 class="app-h1">
          Welcome back, <span class="accent">{{ session.user?.username }}</span>
        </h1>
        <p class="app-sub">Your plan, credit and invitations at a glance.</p>
      </div>
      <div class="tools">
        <RouterLink class="btn btn-red" to="/app/billing">Manage plan</RouterLink>
        <RouterLink class="btn btn-ghost" to="/app/referrals">Invite</RouterLink>
      </div>
    </div>

    <div class="stat-row">
      <div class="stat-card">
        <div class="k">Plan</div>
        <div class="v">{{ planLabel }}</div>
        <div class="m">
          {{ subscription.data.value?.subscription.status ?? 'loading' }}
          <span v-if="subscription.data.value?.subscription.cancelAtPeriodEnd"> · ends at period end</span>
        </div>
      </div>
      <div class="stat-card">
        <div class="k">Credit available</div>
        <div class="v">{{ credit }}</div>
        <div class="m">{{ formatMoney(session.balance?.pendingCents ?? 0) }} pending</div>
      </div>
      <div class="stat-card">
        <div class="k">Invitations</div>
        <div class="v">{{ invited }}</div>
        <div class="m">{{ credited }} credited</div>
      </div>
    </div>

    <div class="app-cols">
      <div class="panel">
        <div class="panel-head">
          <span class="t">Getting started</span>
          <RouterLink class="link" to="/app/account">Account settings</RouterLink>
        </div>
        <ul class="checklist">
          <li v-for="item in checklist" :key="item.label">
            <span class="type-pill" :class="item.done ? 'credit' : 'debit'">
              {{ item.done ? 'Done' : 'Open' }}
            </span>
            <RouterLink :to="item.to">{{ item.label }}</RouterLink>
          </li>
        </ul>
        <div v-if="referrals.error.value" class="panel-body">
          <p class="form-error">{{ referrals.error.value }}</p>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <span class="t">Referrals</span>
          <RouterLink class="link" to="/app/referrals">Open referrals</RouterLink>
        </div>
        <div class="panel-body">
          <p class="field-hint">
            {{ invited }} invited, {{ credited }} credited. Share your referral link from the
            referrals page to earn account credit.
          </p>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.checklist {
  list-style: none;
  margin: 0;
  padding: 8px 0;
}
.checklist li {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--border);
  font-size: calc(14px * var(--text-scale, 1));
}
.checklist li:last-child {
  border-bottom: 0;
}
.checklist a {
  color: var(--fg);
  text-decoration: underline;
  text-underline-offset: 2px;
}
</style>
