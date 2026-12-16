<script setup lang="ts">
import { computed, ref } from 'vue';
import { useAsync } from '@auth-template/shared/vue';
import type { PlanSummary, SubscriptionSummary } from '@auth-template/shared';
import { api, errorMessage } from '../../lib/api';
import { formatDate, formatPrice } from '../../lib/format';
import { isUnverified, session } from '../../stores/session';

interface PaymentMethod {
  id: string;
  brand: string;
  last4: string;
  expMonth: number;
  expYear: number;
  isDefault: boolean;
}

const plans = useAsync(() => api.get<{ plans: PlanSummary[] }>('/billing/plans'));
const subscription = useAsync(() => api.get<{ subscription: SubscriptionSummary }>('/billing/subscription'));
const methods = useAsync(() => api.get<{ paymentMethods: PaymentMethod[] }>('/billing/payment-methods'));

const busy = ref(false);
const error = ref('');

const current = computed(() => subscription.data.value?.subscription);
const currentCode = computed(() => current.value?.planCode ?? 'free');
const unverified = computed(() => isUnverified());

const priceLabel = (plan: PlanSummary): string =>
  plan.priceCents === null ? 'Free' : `${formatPrice(plan.priceCents)} / mo`;

async function checkout(code: 'pro' | 'business'): Promise<void> {
  error.value = '';
  busy.value = true;
  try {
    const { url } = await api.post<{ url: string }>('/billing/checkout', { plan: code });
    window.location.assign(url);
  } catch (e) {
    error.value = errorMessage(e);
  } finally {
    busy.value = false;
  }
}

async function portal(): Promise<void> {
  error.value = '';
  busy.value = true;
  try {
    const { url } = await api.post<{ url: string }>('/billing/portal');
    window.location.assign(url);
  } catch (e) {
    error.value = errorMessage(e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div>
    <div class="app-page-head">
      <div class="titles">
        <div class="app-breadcrumb">Account / Billing</div>
        <h1 class="app-h1">Billing</h1>
        <p class="app-sub">Plan, payment method and invoices in one place.</p>
      </div>
      <div class="tools">
        <button v-if="!unverified" class="btn btn-ghost" type="button" :disabled="busy" @click="portal">
          Manage billing
        </button>
        <RouterLink v-else class="btn btn-ghost" to="/verify-email">Verify email</RouterLink>
      </div>
    </div>

    <div class="credits-top">
      <div class="balance-card">
        <div class="k">Your plan</div>
        <div class="big">
          {{ currentCode.charAt(0).toUpperCase() + currentCode.slice(1) }}
          <small>{{ current?.status ?? 'none' }}</small>
        </div>
        <div class="m">
          <template v-if="current?.cancelAtPeriodEnd">
            Cancels {{ formatDate(current.currentPeriodEnd) }}.
          </template>
          <template v-else-if="current?.currentPeriodEnd">
            Renews {{ formatDate(current.currentPeriodEnd) }}.
          </template>
          <template v-else-if="current?.compedUntil">
            Complimentary access until {{ formatDate(current.compedUntil) }}.
          </template>
          <template v-else>No renewal on file.</template>
        </div>
        <div class="balance-actions">
          <RouterLink class="btn btn-ghost" to="/app/credits">View credit</RouterLink>
          <button v-if="session.user?.primaryEmailVerified" class="btn btn-ghost" type="button" :disabled="busy" @click="portal">
            Invoices
          </button>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <span class="t">How you pay</span>
          <button class="link" type="button" :disabled="busy" @click="portal">Replace card</button>
        </div>
        <p v-if="unverified" class="panel-body form-error">
          Verify your email before starting a subscription.
        </p>
        <template v-else-if="(methods.data.value?.paymentMethods.length ?? 0) > 0">
          <div v-for="method in methods.data.value?.paymentMethods" :key="method.id" class="pay-row">
            <div>
              <div class="card-num">•••• •••• •••• {{ method.last4 }}</div>
              <div class="card-meta">
                {{ method.brand }} · expires {{ String(method.expMonth).padStart(2, '0') }}/{{ method.expYear }}
              </div>
            </div>
            <span v-if="method.isDefault" class="type-pill credit">Default</span>
          </div>
        </template>
        <div v-else class="panel-body">
          <p class="panel-copy">No card on file. Cards are added securely in the Stripe portal.</p>
        </div>
      </div>
    </div>

    <p v-if="error" class="form-error" role="alert">{{ error }}</p>

    <div class="panel" style="margin-top: 8px">
      <div class="panel-head">
        <span class="t">Plans</span>
        <span class="link">Prices in USD</span>
      </div>
      <table class="app-table">
        <thead>
          <tr>
            <th>Plan</th>
            <th>Price</th>
            <th style="text-align: right">Action</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="plan in plans.data.value?.plans ?? []" :key="plan.code">
            <td class="team">
              {{ plan.name }}
              <span v-if="plan.code === currentCode" class="you">Current</span>
            </td>
            <td class="num">{{ priceLabel(plan) }}</td>
            <td class="num">
              <button
                v-if="plan.code !== 'free' && plan.code !== currentCode && session.user?.primaryEmailVerified"
                class="btn btn-red"
                type="button"
                :disabled="busy"
                @click="checkout(plan.code as 'pro' | 'business')"
              >
                Choose {{ plan.name }}
              </button>
              <RouterLink v-else-if="plan.code !== 'free' && !session.user?.primaryEmailVerified" class="link" to="/verify-email">
                Verify email
              </RouterLink>
              <span v-else class="field-hint">—</span>
            </td>
          </tr>
        </tbody>
      </table>
      <div class="panel-body">
        <p class="field-hint">
          Invoices and receipts live in the Stripe billing portal. Cancelling keeps access until the
          end of the period.
        </p>
      </div>
    </div>
  </div>
</template>
