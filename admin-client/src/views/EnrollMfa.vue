<script setup lang="ts">
import { ref } from 'vue';
import { useRouter } from 'vue-router';
import { startRegistration } from '@simplewebauthn/browser';
import type {
  PublicKeyCredentialCreationOptionsJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/browser';
import { api, ApiFailure } from '../lib/api';
import { refreshSession } from '../stores/session';

const secret = ref('');
const otpauthUri = ref('');
const code = ref('');
const recoveryCodes = ref<string[]>([]);
const enrolled = ref(false);
const error = ref('');
const pending = ref(false);
const passkeyPending = ref(false);
const router = useRouter();

function failureMessage(e: unknown): string {
  if (e instanceof ApiFailure) return e.message;
  if (e instanceof Error) return e.message;
  return 'Something went wrong.';
}

async function begin(): Promise<void> {
  error.value = '';
  pending.value = true;
  try {
    const result = await api.post<{ secret: string; otpauthUri: string }>('/auth/mfa/totp/begin');
    secret.value = result.secret;
    otpauthUri.value = result.otpauthUri;
  } catch (e) {
    error.value = failureMessage(e);
  } finally {
    pending.value = false;
  }
}
void begin();

async function confirm(): Promise<void> {
  error.value = '';
  pending.value = true;
  try {
    const result = await api.post<{ ok: true; recoveryCodes: string[] }>('/auth/mfa/totp/confirm', {
      code: code.value,
    });
    recoveryCodes.value = result.recoveryCodes;
    enrolled.value = true;
  } catch (e) {
    error.value = failureMessage(e);
  } finally {
    pending.value = false;
  }
}

async function enrollPasskey(): Promise<void> {
  error.value = '';
  passkeyPending.value = true;
  try {
    const { options } = await api.post<{ options: PublicKeyCredentialCreationOptionsJSON }>(
      '/auth/mfa/webauthn/begin',
    );
    const response: RegistrationResponseJSON = await startRegistration({ optionsJSON: options });
    const result = await api.post<{ ok?: boolean; recoveryCodes?: string[] }>(
      '/auth/mfa/webauthn/finish',
      { response },
    );
    recoveryCodes.value = result.recoveryCodes ?? [];
    enrolled.value = true;
  } catch (e) {
    error.value = failureMessage(e);
  } finally {
    passkeyPending.value = false;
  }
}

async function finish(): Promise<void> {
  await refreshSession();
  router.push('/');
}
</script>

<template>
  <div class="flex min-h-screen items-center justify-center bg-bg px-4 py-10 text-text">
    <div class="w-full max-w-sm border border-border bg-panel p-6">
      <p class="font-mono text-sm font-semibold tracking-widest text-amber-text">ENROLL AN AUTHENTICATOR</p>
      <p v-if="error" role="alert" class="mt-4 text-sm text-danger">{{ error }}</p>

      <template v-if="enrolled">
        <template v-if="recoveryCodes.length">
          <p class="mt-2 text-sm text-text-muted">
            Save these recovery codes now — each is shown only once and lets you back in if you lose
            your authenticator.
          </p>
          <ul class="mt-3 grid grid-cols-2 gap-1 border border-border bg-bg p-3 font-mono text-xs">
            <li v-for="rc in recoveryCodes" :key="rc">{{ rc }}</li>
          </ul>
        </template>
        <p v-else class="mt-2 text-sm text-text-muted">
          Passkey enrolled. You can sign in with it from now on.
        </p>
        <button
          type="button"
          class="mt-6 w-full border border-amber bg-amber py-2 text-sm font-semibold text-accent-ink"
          @click="finish"
        >
          Continue
        </button>
      </template>

      <template v-else>
        <p class="mt-2 text-sm text-text-muted">
          Add this account to an authenticator app using the secret below, or paste the URI if your
          app supports it. You can also enroll a passkey instead.
        </p>

        <label class="mt-4 block text-xs uppercase tracking-widest text-text-muted">Secret</label>
        <p class="mt-1 break-all border border-border bg-bg px-3 py-2 font-mono text-sm">{{ secret }}</p>

        <label class="mt-4 block text-xs uppercase tracking-widest text-text-muted">Otpauth URI</label>
        <p class="mt-1 break-all border border-border bg-bg px-3 py-2 font-mono text-xs">{{ otpauthUri }}</p>

        <form novalidate @submit.prevent="confirm">
          <label class="mt-4 block text-xs uppercase tracking-widest text-text-muted" for="code">
            6-digit code
          </label>
          <input
            id="code"
            v-model="code"
            type="text"
            inputmode="numeric"
            maxlength="6"
            required
            class="mt-1 w-full border border-border bg-bg px-3 py-2 text-sm text-text"
          />

          <button
            type="submit"
            :disabled="pending"
            class="mt-6 w-full border border-amber bg-amber py-2 text-sm font-semibold text-accent-ink disabled:opacity-50"
          >
            {{ pending ? 'Confirming…' : 'Confirm' }}
          </button>
        </form>

        <div class="mt-6 border-t border-border pt-4">
          <p class="text-xs text-text-muted">
            Or use this device's biometrics or security key instead of an authenticator app.
          </p>
          <button
            type="button"
            :disabled="passkeyPending"
            class="mt-3 w-full border border-border py-2 text-sm text-amber-text hover:border-amber disabled:opacity-50"
            @click="enrollPasskey"
          >
            {{ passkeyPending ? 'Waiting for passkey…' : 'Use a passkey instead' }}
          </button>
        </div>
      </template>
    </div>
  </div>
</template>
