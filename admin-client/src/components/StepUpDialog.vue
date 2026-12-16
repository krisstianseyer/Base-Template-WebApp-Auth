<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue';
import { startAuthentication } from '@simplewebauthn/browser';
import { api, ApiFailure } from '../lib/api';
import {
  stepUpCancel as cancel,
  stepUpError as error,
  stepUpKind as kind,
  stepUpOpen as open,
  stepUpPending as pending,
  stepUpSubmit as submit,
} from '../lib/stepUp';

const dialog = useTemplateRef<HTMLDialogElement>('dialog');
const method = ref<'totp' | 'recovery' | 'webauthn'>('totp');
const code = ref('');
const password = ref('');
const passkeyPending = ref(false);

const isPassword = computed(() => kind.value === 'password');

/**
 * `showModal()` makes the page inert but does not move focus into the dialog,
 * so the first keystroke after opening used to land on the trigger behind it.
 * Focus the first field explicitly and hand focus back on close.
 */
let previousFocus: HTMLElement | null = null;

function focusFirstField(): void {
  dialog.value?.querySelector<HTMLElement>('input:not([disabled]), button:not([disabled])')?.focus();
}

function restoreFocus(): void {
  previousFocus?.focus?.();
  previousFocus = null;
}

onBeforeUnmount(restoreFocus);

watch(open, async (isOpen) => {
  if (isOpen) {
    previousFocus = document.activeElement as HTMLElement | null;
    method.value = 'totp';
    code.value = '';
    password.value = '';
    dialog.value?.showModal();
    await nextTick();
    focusFirstField();
  } else {
    dialog.value?.close();
    restoreFocus();
  }
});

async function onSubmit(): Promise<void> {
  if (isPassword.value) {
    await submit({ method: 'password', password: password.value });
    return;
  }
  await submit({ method: method.value === 'recovery' ? 'recovery' : 'totp', code: code.value.trim() });
}

async function usePasskey(): Promise<void> {
  error.value = null;
  passkeyPending.value = true;
  try {
    const { options } = await api.post<{ options: Record<string, unknown> }>(
      '/auth/step-up/webauthn/challenge',
    );
    const response = await startAuthentication({
      optionsJSON: options as unknown as Parameters<typeof startAuthentication>[0]['optionsJSON'],
    });
    await submit({ method: 'webauthn', response });
  } catch (e) {
    error.value = e instanceof ApiFailure || e instanceof Error ? e.message : 'Passkey failed.';
  } finally {
    passkeyPending.value = false;
  }
}
</script>

<template>
  <dialog
    ref="dialog"
    class="m-auto w-full max-w-sm rounded border border-border bg-panel p-6 text-text backdrop:bg-black/70"
    @cancel.prevent="cancel"
  >
    <p class="font-mono text-xs uppercase tracking-widest text-amber-text">Re-verify identity</p>
    <p class="mt-2 text-sm text-text-muted">
      This change needs a freshly proven factor. Unlock for 15 minutes.
    </p>

    <form novalidate class="mt-4" @submit.prevent="onSubmit">
      <div v-if="isPassword" class="mt-2">
        <label class="font-mono text-xs uppercase tracking-widest text-text-muted" for="step-password">
          Password
        </label>
        <input
          id="step-password"
          v-model="password"
          type="password"
          autocomplete="current-password"
          required
          class="mt-1 w-full rounded border border-border bg-bg px-3 py-1.5 text-sm text-text focus:border-amber focus:outline-none"
        />
      </div>

      <template v-else>
        <div class="flex gap-2 text-xs uppercase tracking-widest">
          <button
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
            type="button"
            class="border px-3 py-1"
            :class="method === 'webauthn' ? 'border-amber text-amber-text' : 'border-border text-text-muted'"
            :disabled="passkeyPending"
            @click="usePasskey"
          >
            {{ passkeyPending ? 'Waiting…' : 'Passkey' }}
          </button>
        </div>

        <template v-if="method !== 'webauthn'">
          <label class="mt-4 block font-mono text-xs uppercase tracking-widest text-text-muted" for="step-code">
            Code
          </label>
          <input
            id="step-code"
            v-model="code"
            type="text"
            :inputmode="method === 'totp' ? 'numeric' : 'text'"
            autocomplete="one-time-code"
            :maxlength="method === 'totp' ? 6 : 64"
            required
            class="mt-1 w-full rounded border border-border bg-bg px-3 py-1.5 font-mono text-sm tracking-widest text-text focus:border-amber focus:outline-none"
          />
        </template>
      </template>

      <p v-if="error" role="alert" class="mt-3 text-sm text-danger">{{ error }}</p>

      <div class="mt-5 flex justify-end gap-3 text-sm">
        <button type="button" :disabled="pending" class="text-text-muted hover:text-text" @click="cancel">
          Cancel
        </button>
        <button
          v-if="isPassword || method !== 'webauthn'"
          type="submit"
          :disabled="pending"
          class="rounded border border-amber bg-amber px-3 py-1 font-semibold text-accent-ink disabled:opacity-50"
        >
          {{ pending ? 'Verifying…' : 'Verify' }}
        </button>
      </div>
    </form>
  </dialog>
</template>
