<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRouter } from 'vue-router';
import { usePreferences } from '@auth-template/shared/vue';
import { api, errorMessage } from '../lib/api';
import { formatMoney } from '../lib/format';
import { isUnverified, session, signOut } from '../stores/session';

const router = useRouter();
const { resolvedTheme, setTheme } = usePreferences();

const overview = [
  { label: 'Overview', to: '/app', icon: ['M3 10.5 12 3l9 7.5V21H3Z'] },
];

const account = [
  { label: 'Credits', to: '/app/credits', icon: ['M2 6h20v13H2z', 'M2 11h20'] },
  {
    label: 'Invites',
    to: '/app/referrals',
    icon: ['M9 12a3.4 3.4 0 1 0 0-6.8A3.4 3.4 0 0 0 9 12Z', 'M2.5 20a6.5 6.5 0 0 1 13 0M17 8h5M19.5 5.5v5'],
  },
  { label: 'Billing', to: '/app/billing', icon: ['M4 3h16v18l-4-3-4 3-4-3-4 3Z', 'M8 8h8M8 12h5'] },
  {
    label: 'Account',
    to: '/app/account',
    icon: ['M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6'],
  },
];

const initial = computed(() => session.user?.username.charAt(0).toUpperCase() ?? '?');
const balance = computed(() => formatMoney(session.balance?.payableCents ?? 0));
const unverified = computed(() => isUnverified());

const resendState = ref<'idle' | 'sending' | 'sent' | 'error'>('idle');
const resendMessage = ref('');

function toggleTheme(): void {
  setTheme(resolvedTheme.value === 'dark' ? 'light' : 'dark');
}

async function resendVerification(): Promise<void> {
  resendState.value = 'sending';
  resendMessage.value = '';
  try {
    await api.post('/auth/resend-verification');
    resendState.value = 'sent';
    resendMessage.value = 'Verification email sent.';
  } catch (e) {
    resendState.value = 'error';
    resendMessage.value = errorMessage(e);
  }
}

async function logOut(): Promise<void> {
  await signOut();
  await router.push({ name: 'signin' });
}
</script>

<template>
  <div class="app-frame">
    <div class="app-titlebar">
      <RouterLink class="brand" to="/">
        <span class="hex">AT</span>
        <span class="brand-name"><strong>AUTH</strong></span>
      </RouterLink>

      <div class="right">
        <span class="credit-pill"><b>{{ balance }}</b> credit</span>
        <button
          class="tb-btn"
          type="button"
          :aria-label="`Switch to ${resolvedTheme === 'dark' ? 'light' : 'dark'} theme`"
          @click="toggleTheme"
        >
          <svg
            v-if="resolvedTheme === 'dark'"
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.7"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="4.2" />
            <path d="M12 2v2.4M12 19.6V22M2 12h2.4M19.6 12H22M4.9 4.9l1.7 1.7M17.4 17.4l1.7 1.7M19.1 4.9l-1.7 1.7M6.6 17.4l-1.7 1.7" />
          </svg>
          <svg v-else width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true">
            <path d="M21 12.8A8.5 8.5 0 1 1 11.2 3a6.6 6.6 0 0 0 9.8 9.8Z" />
          </svg>
        </button>
        <RouterLink to="/app/account" class="avatar is-lg" :aria-label="`Account: ${session.user?.username ?? ''}`">
          {{ initial }}
        </RouterLink>
      </div>
    </div>

    <div v-if="unverified" class="banner" role="status">
      <span>Verify your email to unlock billing and security changes.</span>
      <button
        type="button"
        class="btn btn-ghost"
        :disabled="resendState === 'sending' || resendState === 'sent'"
        @click="resendVerification"
      >
        {{ resendState === 'sending' ? 'Sending…' : resendState === 'sent' ? 'Sent' : 'Resend link' }}
      </button>
      <span v-if="resendMessage" class="field-hint">{{ resendMessage }}</span>
    </div>

    <div class="app-body">
      <aside class="app-rail">
        <div class="rail-sec">Overview</div>
        <RouterLink v-for="item in overview" :key="item.label" class="rail-link" :to="item.to" exact-active-class="is-active">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true">
            <path v-for="d in item.icon" :key="d" :d="d" />
          </svg>
          {{ item.label }}
        </RouterLink>

        <div class="rail-sec">Account</div>
        <RouterLink v-for="item in account" :key="item.label" class="rail-link" :to="item.to" exact-active-class="is-active">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true">
            <path v-for="d in item.icon" :key="d" :d="d" />
          </svg>
          {{ item.label }}
        </RouterLink>

        <button type="button" class="rail-link rail-signout" @click="logOut">Sign out</button>
      </aside>

      <main class="app-main">
        <RouterView />
      </main>
    </div>
  </div>
</template>

<style scoped>
.rail-signout {
  width: 100%;
  margin-top: 8px;
  border: 0;
  background: none;
  text-align: left;
}
.banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  padding: 12px 18px;
  border-bottom: 1px solid var(--border);
  background: var(--accent-tint, #333333);
  color: var(--accent-ink, #ffffff);
  font-size: calc(13px * var(--text-scale, 1));
}
.banner .btn {
  min-height: 36px;
  padding: 0 12px;
}
</style>
