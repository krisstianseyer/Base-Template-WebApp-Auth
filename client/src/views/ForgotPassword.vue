<script setup lang="ts">
import { ref } from 'vue';
import AuthLayout from '../components/AuthLayout.vue';
import TurnstileWidget from '../components/TurnstileWidget.vue';
import { api, errorMessage } from '../lib/api';

const identifier = ref('');
const sendToBackups = ref(false);
const token = ref('');
const error = ref('');
const busy = ref(false);
const sent = ref(false);

async function submit(): Promise<void> {
  if (busy.value) return;
  error.value = '';
  busy.value = true;
  try {
    await api.post('/auth/forgot-password', {
      identifier: identifier.value.trim(),
      sendToBackups: sendToBackups.value,
      turnstileToken: token.value,
    });
    sent.value = true;
  } catch (e) {
    error.value = errorMessage(e);
    // A Turnstile token is single-use; clear it so the widget issues a new one
    // before the next attempt instead of resending a spent token.
    token.value = '';
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <AuthLayout
    title="Reset password"
    subtitle="Give us the email or username on your account and we'll send a link that works for one hour."
  >
    <template v-if="sent">
      <p class="panel-copy">
        If that account exists, a reset link is on its way. The link expires in one hour.
      </p>
      <RouterLink class="btn btn-red" to="/signin">Back to sign in</RouterLink>
    </template>

    <form v-else novalidate @submit.prevent="submit">
      <label class="field">
        <span class="label">Email or username</span>
        <input
          v-model="identifier"
          type="text"
          autocomplete="username"
          class="input"
          placeholder="you@example.com"
          required
          autofocus
        />
      </label>

      <label class="checkline">
        <input v-model="sendToBackups" type="checkbox" />
        <span>Also send the link to my other verified email addresses.</span>
      </label>

      <p v-if="error" class="form-error" role="alert">{{ error }}</p>

      <TurnstileWidget v-model="token" />

      <button class="btn btn-red" type="submit" :disabled="busy">
        {{ busy ? 'Sending…' : 'Send reset link' }}
      </button>
    </form>

    <template #footer>
      Remembered it? <RouterLink to="/signin">Sign in</RouterLink>
    </template>
  </AuthLayout>
</template>
