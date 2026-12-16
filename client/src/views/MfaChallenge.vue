<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { startAuthentication } from '@simplewebauthn/browser';
import AuthLayout from '../components/AuthLayout.vue';
import { api, errorMessage } from '../lib/api';
import { refreshSession } from '../stores/session';

type Method = 'totp' | 'email_otp' | 'recovery' | 'webauthn';

const route = useRoute();
const router = useRouter();

const available = (() => {
  try {
    const raw = sessionStorage.getItem('auth-template.mfa.methods');
    const parsed = raw ? (JSON.parse(raw) as Method[]) : [];
    return new Set<Method>(parsed.length ? parsed : ['totp', 'email_otp', 'recovery']);
  } catch {
    return new Set<Method>(['totp']);
  }
})();

const method = ref<Method>(available.has('totp') ? 'totp' : (available.values().next().value ?? 'totp'));
const code = ref('');
const error = ref('');
const notice = ref('');
const busy = ref(false);

const maxLength = computed(() => (method.value === 'email_otp' ? 8 : method.value === 'totp' ? 6 : 64));

async function verify(): Promise<void> {
  if (busy.value) return;
  error.value = '';
  busy.value = true;
  try {
    await api.post('/auth/mfa/verify', { method: method.value, code: code.value.trim() });
    sessionStorage.removeItem('auth-template.mfa.methods');
    await refreshSession();
    const next =
      typeof route.query.next === 'string' && route.query.next.startsWith('/')
        ? route.query.next
        : '/app';
    await router.push(next);
  } catch (e) {
    error.value = errorMessage(e);
  } finally {
    busy.value = false;
  }
}

async function sendEmailCode(): Promise<void> {
  error.value = '';
  try {
    await api.post('/auth/mfa/email-otp/send');
    method.value = 'email_otp';
    notice.value = 'A new code is on its way to your primary email.';
  } catch (e) {
    error.value = errorMessage(e);
  }
}

async function usePasskey(): Promise<void> {
  error.value = '';
  busy.value = true;
  try {
    const options = await api.post<Record<string, unknown>>('/auth/mfa/webauthn/options');
    const response = await startAuthentication({
      optionsJSON: options as unknown as Parameters<typeof startAuthentication>[0]['optionsJSON'],
    });
    await api.post('/auth/mfa/webauthn/verify', { response });
    sessionStorage.removeItem('auth-template.mfa.methods');
    await refreshSession();
    await router.push('/app');
  } catch (e) {
    error.value = errorMessage(e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <AuthLayout
    title="Enter your code"
    subtitle="Confirm it's you with a second factor before we open the app."
  >
    <div class="chip-row" role="tablist" aria-label="Second factor">
      <button
        v-if="available.has('totp')"
        type="button"
        class="chip"
        :class="{ 'is-current': method === 'totp' }"
        role="tab"
        :aria-selected="method === 'totp'"
        @click="method = 'totp'"
      >
        Authenticator
      </button>
      <button
        v-if="available.has('email_otp')"
        type="button"
        class="chip"
        :class="{ 'is-current': method === 'email_otp' }"
        role="tab"
        :aria-selected="method === 'email_otp'"
        @click="method = 'email_otp'"
      >
        Email code
      </button>
      <button
        v-if="available.has('recovery')"
        type="button"
        class="chip"
        :class="{ 'is-current': method === 'recovery' }"
        role="tab"
        :aria-selected="method === 'recovery'"
        @click="method = 'recovery'"
      >
        Recovery code
      </button>
    </div>

    <form novalidate @submit.prevent="verify">
      <label v-if="method !== 'email_otp' || notice" class="field">
        <span class="label">
          {{
            method === 'totp'
              ? 'Six-digit code'
              : method === 'email_otp'
                ? 'Eight-digit email code'
                : 'Recovery code'
          }}
        </span>
        <input
          v-model="code"
          type="text"
          :inputmode="method === 'recovery' ? 'text' : 'numeric'"
          autocomplete="one-time-code"
          :maxlength="maxLength"
          class="input code-input"
          required
          autofocus
        />
      </label>

      <p v-if="method === 'email_otp' && !notice" class="panel-copy">
        Email a one-time code to your primary address, then type it here.
      </p>
      <button
        v-if="method === 'email_otp' && !notice"
        type="button"
        class="btn btn-ghost"
        @click="sendEmailCode"
      >
        Send code
      </button>

      <p v-if="notice" class="saved-note" role="status">{{ notice }}</p>
      <p v-if="error" class="form-error" role="alert">{{ error }}</p>

      <button class="btn btn-red" type="submit" :disabled="busy || !code.trim()">
        {{ busy ? 'Checking…' : 'Confirm code' }}
      </button>
    </form>

    <button
      v-if="available.has('webauthn')"
      type="button"
      class="btn btn-ghost"
      :disabled="busy"
      @click="usePasskey"
    >
      Use a passkey instead
    </button>

    <template #footer>
      Lost the app? Use a recovery code, or <RouterLink to="/signin">start over</RouterLink>.
    </template>
  </AuthLayout>
</template>

<style scoped>
.code-input {
  font-family: var(--mono);
  font-size: calc(22px * var(--text-scale, 1));
  letter-spacing: 0.4em;
  text-align: center;
}
.chip-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 20px;
}
</style>
