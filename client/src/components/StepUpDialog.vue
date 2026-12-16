<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import type { MfaStatus } from '@auth-template/shared';
import { api, errorMessage } from '../lib/api';

const props = defineProps<{ open: boolean; status: MfaStatus | null }>();
const emit = defineEmits<{
  close: [];
  verified: [payload: { password?: string }];
}>();

type Method = 'totp' | 'recovery' | 'email_otp';

const method = ref<Method>('totp');
const code = ref('');
const password = ref('');
const error = ref('');
const notice = ref('');
const busy = ref(false);
const dialogEl = ref<HTMLElement | null>(null);

/**
 * This dialog is a plain div, so it has none of `<dialog>`'s modal behaviour:
 * without this, Tab walks into the page behind it and Escape only works while a
 * child happens to hold focus. One keydown handler on the dialog keeps focus
 * inside and restores the trigger on close.
 */
let previousFocus: HTMLElement | null = null;

function focusables(): HTMLElement[] {
  const root = dialogEl.value;
  if (!root) return [];
  return Array.from(
    root.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((el) => el.offsetParent !== null);
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault();
    emit('close');
    return;
  }
  if (event.key !== 'Tab') return;
  const items = focusables();
  const first = items[0];
  const last = items[items.length - 1];
  if (!first || !last) {
    event.preventDefault();
    return;
  }
  const active = document.activeElement as HTMLElement | null;
  const inside = !!active && dialogEl.value?.contains(active);
  if (event.shiftKey && (!inside || active === first)) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (!inside || active === last)) {
    event.preventDefault();
    first.focus();
  }
}

function restoreFocus(): void {
  previousFocus?.focus?.();
  previousFocus = null;
}

onBeforeUnmount(restoreFocus);

const hasMfa = computed(() => {
  const s = props.status;
  if (!s) return false;
  return s.totpEnrolled || s.emailOtpEnrolled || s.webauthnCredentials.length > 0;
});

const methods = computed<Method[]>(() => {
  const list: Method[] = [];
  if (props.status?.totpEnrolled) list.push('totp');
  if (props.status?.emailOtpEnrolled) list.push('email_otp');
  list.push('recovery');
  return list;
});

watch(
  () => props.open,
  async (open) => {
    if (!open) {
      restoreFocus();
      return;
    }
    previousFocus = document.activeElement as HTMLElement | null;
    error.value = '';
    notice.value = '';
    code.value = '';
    password.value = '';
    method.value = methods.value[0] ?? 'totp';
    await nextTick();
    focusables()[0]?.focus();
  },
);

async function sendEmail(): Promise<void> {
  error.value = '';
  try {
    await api.post('/account/step-up/challenge', { method: 'email_otp' });
    notice.value = 'Code sent to your primary email.';
    method.value = 'email_otp';
  } catch (e) {
    error.value = errorMessage(e);
  }
}

async function verify(): Promise<void> {
  error.value = '';
  busy.value = true;
  try {
    if (!hasMfa.value) {
      if (!password.value) {
        error.value = 'Enter your password.';
        return;
      }
      emit('verified', { password: password.value });
      return;
    }
    await api.post('/account/step-up', { method: method.value, code: code.value.trim() });
    emit('verified', {});
  } catch (e) {
    error.value = errorMessage(e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div v-if="open" class="dialog-backdrop" @click.self="emit('close')">
    <div
      ref="dialogEl"
      class="dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="step-up-title"
      @keydown="onKeydown"
    >
      <h2 id="step-up-title">Confirm it's you</h2>
      <p class="dialog-copy">
        {{
          hasMfa
            ? 'This change needs a fresh second factor.'
            : 'Re-enter your account password to continue.'
        }}
      </p>

      <template v-if="hasMfa">
        <div class="chip-row" role="tablist" aria-label="Second factor">
          <button
            v-for="m in methods"
            :key="m"
            type="button"
            class="chip"
            :class="{ 'is-current': method === m }"
            role="tab"
            :aria-selected="method === m"
            @click="method = m"
          >
            {{ m === 'totp' ? 'Authenticator' : m === 'email_otp' ? 'Email code' : 'Recovery code' }}
          </button>
        </div>

        <button
          v-if="method === 'email_otp' && !notice"
          type="button"
          class="btn btn-ghost"
          @click="sendEmail"
        >
          Send me a code
        </button>

        <label v-if="method !== 'email_otp' || notice" class="field">
          <span class="label">{{ method === 'totp' ? 'Six-digit code' : 'Code' }}</span>
          <input
            v-model="code"
            class="input"
            type="text"
            inputmode="numeric"
            autocomplete="one-time-code"
            autofocus
          />
        </label>
        <p v-if="notice" class="saved-note">{{ notice }}</p>
      </template>

      <label v-else class="field">
        <span class="label">Password</span>
        <input
          v-model="password"
          class="input"
          type="password"
          autocomplete="current-password"
          autofocus
        />
      </label>

      <p v-if="error" class="form-error" role="alert">{{ error }}</p>

      <div class="dialog-actions">
        <button type="button" class="btn btn-ghost" @click="emit('close')">Cancel</button>
        <button type="button" class="btn btn-red" :disabled="busy" @click="verify">
          {{ busy ? 'Checking…' : 'Confirm' }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.dialog-backdrop {
  position: fixed;
  inset: 0;
  display: grid;
  place-items: center;
  padding: 20px;
  background: rgba(20, 20, 20, 0.6);
  z-index: 60;
}
.dialog {
  width: min(420px, 100%);
  padding: 24px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--surface);
  color: var(--fg);
}
.dialog h2 {
  font-family: var(--display);
  font-size: calc(22px * var(--text-scale, 1));
  text-transform: uppercase;
  letter-spacing: -0.01em;
}
.dialog-copy {
  margin: 10px 0 18px;
  font-size: calc(14px * var(--text-scale, 1));
  color: var(--muted);
}
.dialog-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 20px;
}
.chip-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 16px;
}
</style>
