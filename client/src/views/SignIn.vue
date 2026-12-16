<script setup lang="ts">
import { ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import AuthLayout from '../components/AuthLayout.vue';
import TurnstileWidget from '../components/TurnstileWidget.vue';
import { api, errorMessage } from '../lib/api';
import { refreshSession } from '../stores/session';

interface LoginResult {
  user?: unknown;
  mfaRequired?: boolean;
  methods?: string[];
}

const router = useRouter();
const route = useRoute();

const username = ref('');
const password = ref('');
const token = ref('');
const showPassword = ref(false);
const error = ref('');
const busy = ref(false);

async function submit(): Promise<void> {
  if (busy.value) return;
  error.value = '';
  busy.value = true;
  try {
    const result = await api.post<LoginResult>('/auth/login', {
      username: username.value.trim(),
      password: password.value,
      turnstileToken: token.value,
    });
    if (result.mfaRequired) {
      sessionStorage.setItem('auth-template.mfa.methods', JSON.stringify(result.methods ?? []));
      await router.push({ name: 'mfa', query: { next: route.query.next } });
      return;
    }
    await refreshSession();
    const next =
      typeof route.query.next === 'string' && route.query.next.startsWith('/')
        ? route.query.next
        : '/app';
    await router.push(next);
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
  <AuthLayout title="Sign in" subtitle="Manage your account, billing and referrals.">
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
        <span class="label">Password</span>
        <span class="pw-wrap">
          <input
            v-model="password"
            :type="showPassword ? 'text' : 'password'"
            autocomplete="current-password"
            class="input"
            placeholder="••••••••••••"
            required
          />
          <button type="button" class="reveal" @click="showPassword = !showPassword">
            {{ showPassword ? 'Hide' : 'Show' }}
          </button>
        </span>
      </label>

      <div class="auth-row">
        <RouterLink to="/forgot-password">Forgot your password?</RouterLink>
      </div>

      <p v-if="error" class="form-error" role="alert">{{ error }}</p>

      <TurnstileWidget v-model="token" />

      <button class="btn btn-red" type="submit" :disabled="busy">
        {{ busy ? 'Signing in…' : 'Sign in' }}
      </button>
    </form>

    <template #footer>
      New to Auth Template? <RouterLink to="/signup">Create an account</RouterLink>
    </template>
  </AuthLayout>
</template>
