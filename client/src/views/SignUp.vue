<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import AuthLayout from '../components/AuthLayout.vue';
import TurnstileWidget from '../components/TurnstileWidget.vue';
import { api, errorMessage } from '../lib/api';

const router = useRouter();
const route = useRoute();

const username = ref('');
const email = ref('');
const password = ref('');
const showPassword = ref(false);
const accepted = ref(false);
const token = ref('');
const error = ref('');
const busy = ref(false);

const referralCode = computed(() =>
  typeof route.query.ref === 'string' ? route.query.ref : undefined,
);

const passwordHint = computed(() =>
  password.value.length === 0
    ? 'At least 12 characters.'
    : password.value.length < 12
      ? `${12 - password.value.length} more characters needed.`
      : 'Long enough.',
);

async function submit(): Promise<void> {
  if (busy.value) return;
  error.value = '';
  if (!accepted.value) {
    error.value = 'Confirm you are 18 or older and accept the terms.';
    return;
  }
  busy.value = true;
  try {
    await api.post('/auth/register', {
      username: username.value.trim(),
      email: email.value.trim(),
      password: password.value,
      turnstileToken: token.value,
      ...(referralCode.value ? { referralCode: referralCode.value } : {}),
    });
    await router.push({ name: 'verify-email', query: { sent: '1', email: email.value.trim() } });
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
  <AuthLayout title="Create account" subtitle="One account for sign-in, billing and referrals.">
    <form novalidate @submit.prevent="submit">
      <label class="field">
        <span class="label">Username</span>
        <input
          v-model="username"
          type="text"
          autocomplete="username"
          class="input"
          placeholder="your_username"
          required
          autofocus
        />
      </label>
      <label class="field">
        <span class="label">Email</span>
        <input
          v-model="email"
          type="email"
          autocomplete="email"
          class="input"
          placeholder="you@example.com"
          required
        />
      </label>
      <label class="field">
        <span class="label">Password</span>
        <span class="pw-wrap">
          <input
            v-model="password"
            :type="showPassword ? 'text' : 'password'"
            autocomplete="new-password"
            class="input"
            placeholder="12+ characters"
            required
          />
          <button type="button" class="reveal" @click="showPassword = !showPassword">
            {{ showPassword ? 'Hide' : 'Show' }}
          </button>
        </span>
        <span class="field-hint">{{ passwordHint }}</span>
      </label>

      <label class="checkline">
        <input v-model="accepted" type="checkbox" required />
        <span>I'm 18 or older and accept the terms of the service.</span>
      </label>

      <p v-if="error" class="form-error" role="alert">{{ error }}</p>

      <TurnstileWidget v-model="token" />

      <button class="btn btn-red" type="submit" :disabled="busy">
        {{ busy ? 'Creating account…' : 'Create account' }}
      </button>
      <p v-if="referralCode" class="field-hint">Referral code {{ referralCode }} will be applied.</p>
    </form>

    <template #footer>
      Already have an account? <RouterLink to="/signin">Sign in</RouterLink>
    </template>
  </AuthLayout>
</template>
