<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import AuthLayout from '../components/AuthLayout.vue';
import { api, errorMessage } from '../lib/api';
import { refreshBalance, session } from '../stores/session';

type State = 'working' | 'ok' | 'error' | 'pending';

const route = useRoute();
const state = ref<State>('working');
const message = ref('');
const resendState = ref<'idle' | 'sending' | 'sent' | 'error'>('idle');
const resendMessage = ref('');

const emailed = computed(() => route.query.sent === '1');
const email = computed(() => (typeof route.query.email === 'string' ? route.query.email : ''));

onMounted(async () => {
  if (emailed.value) {
    state.value = 'pending';
    return;
  }
  const token = typeof route.query.token === 'string' ? route.query.token : '';
  if (!token) {
    state.value = 'error';
    message.value = 'This link is missing its token.';
    return;
  }
  try {
    await api.post('/auth/verify-email', { token });
    state.value = 'ok';
    if (session.user) await refreshBalance();
  } catch (e) {
    state.value = 'error';
    message.value = errorMessage(e);
  }
});

async function resend(): Promise<void> {
  resendState.value = 'sending';
  resendMessage.value = '';
  try {
    await api.post('/auth/resend-verification');
    resendState.value = 'sent';
    resendMessage.value = 'A new verification link is on its way.';
  } catch (e) {
    resendState.value = 'error';
    resendMessage.value = errorMessage(e);
  }
}
</script>

<template>
  <AuthLayout
    title="Confirm your email"
    subtitle="Verification keeps your account recoverable and unlocks billing."
  >
    <p v-if="state === 'working'" class="panel-copy" role="status">Checking your link…</p>

    <template v-else-if="state === 'ok'">
      <p class="panel-copy">Your email is verified.</p>
      <RouterLink class="btn btn-red" :to="session.user ? '/app' : '/signin'">
        {{ session.user ? 'Go to the app' : 'Sign in' }}
      </RouterLink>
    </template>

    <template v-else-if="state === 'pending'">
      <p class="panel-copy">
        We sent a verification link<span v-if="email"> to <strong>{{ email }}</strong></span
        >. Open it to finish setting up your account.
      </p>
      <p class="field-hint">
        You can sign in before verifying, but billing and security changes stay locked until the
        address is confirmed.
      </p>
      <RouterLink class="btn btn-red" to="/signin">Sign in</RouterLink>
    </template>

    <template v-else>
      <p class="panel-copy">{{ message }}</p>
      <p v-if="session.user" class="panel-copy">
        Need a fresh link? Send another email to your primary address.
      </p>
      <button
        v-if="session.user"
        type="button"
        class="btn btn-ghost"
        :disabled="resendState === 'sending' || resendState === 'sent'"
        @click="resend"
      >
        {{ resendState === 'sending' ? 'Sending…' : 'Resend verification' }}
      </button>
      <p v-if="resendMessage" class="field-hint" role="status">{{ resendMessage }}</p>
      <RouterLink class="btn btn-red" to="/signin">Sign in</RouterLink>
    </template>
  </AuthLayout>
</template>
