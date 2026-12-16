<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { startAuthentication } from '@simplewebauthn/browser';
import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/browser';
import { api, ApiFailure } from '../lib/api';
import { refreshSession } from '../stores/session';

const route = useRoute();
const router = useRouter();

const methods = computed(() => String(route.query.methods ?? '').split(',').filter(Boolean));
const method = ref<'totp' | 'recovery'>(methods.value.includes('totp') ? 'totp' : 'recovery');
const code = ref('');
const error = ref('');
const pending = ref(false);

function failureMessage(e: unknown): string {
  if (e instanceof ApiFailure) return e.message;
  if (e instanceof Error) return e.message;
  return 'Something went wrong.';
}

async function onSubmit(): Promise<void> {
  error.value = '';
  pending.value = true;
  try {
    await api.post('/auth/mfa/verify', { method: method.value, code: code.value });
    await refreshSession();
    router.push('/');
  } catch (e) {
    error.value = failureMessage(e);
  } finally {
    pending.value = false;
  }
}

async function withPasskey(): Promise<void> {
  error.value = '';
  pending.value = true;
  try {
    const { options } = await api.post<{ options: PublicKeyCredentialRequestOptionsJSON }>(
      '/auth/webauthn/challenge',
    );
    const response: AuthenticationResponseJSON = await startAuthentication({ optionsJSON: options });
    await api.post('/auth/mfa/verify', { method: 'webauthn', response });
    await refreshSession();
    router.push('/');
  } catch (e) {
    error.value = failureMessage(e);
  } finally {
    pending.value = false;
  }
}
</script>

<template>
  <div class="flex min-h-screen items-center justify-center bg-bg px-4 text-text">
    <form novalidate class="w-full max-w-sm border border-border bg-panel p-6" @submit.prevent="onSubmit">
      <p class="font-mono text-sm font-semibold tracking-widest text-amber-text">VERIFY IDENTITY</p>
      <p v-if="error" role="alert" class="mt-4 text-sm text-danger">{{ error }}</p>

      <div class="mt-4 flex flex-wrap gap-2 text-xs uppercase tracking-widest">
        <button
          v-if="methods.includes('totp')"
          type="button"
          class="border px-3 py-1"
          :class="method === 'totp' ? 'border-amber text-amber-text' : 'border-border text-text-muted'"
          @click="method = 'totp'"
        >
          Authenticator
        </button>
        <button
          type="button"
          class="border px-3 py-1"
          :class="method === 'recovery' ? 'border-amber text-amber-text' : 'border-border text-text-muted'"
          @click="method = 'recovery'"
        >
          Recovery code
        </button>
        <button
          v-if="methods.includes('webauthn')"
          type="button"
          :disabled="pending"
          class="border border-border px-3 py-1 text-text-muted hover:border-amber hover:text-amber-text disabled:opacity-50"
          @click="withPasskey"
        >
          Passkey
        </button>
      </div>

      <label class="mt-4 block text-xs uppercase tracking-widest text-text-muted" for="code">Code</label>
      <input
        id="code"
        v-model="code"
        type="text"
        inputmode="numeric"
        autocomplete="one-time-code"
        :maxlength="method === 'totp' ? 6 : 64"
        required
        class="mt-1 w-full border border-border bg-bg px-3 py-2 text-sm text-text"
      />

      <button
        type="submit"
        :disabled="pending"
        class="mt-6 w-full border border-amber bg-amber py-2 text-sm font-semibold text-accent-ink disabled:opacity-50"
      >
        {{ pending ? 'Verifying…' : 'Verify' }}
      </button>
    </form>
  </div>
</template>
