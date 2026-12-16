<script setup lang="ts">
import { ref } from 'vue';
import { useRouter } from 'vue-router';
import { api, ApiFailure } from '../lib/api';
import { refreshSession } from '../stores/session';

const username = ref('');
const password = ref('');
const error = ref('');
const pending = ref(false);
const router = useRouter();

interface LoginResult {
  mfaRequired?: boolean;
  methods?: string[];
  ok?: boolean;
  mustEnrollMfa?: boolean;
}

async function onSubmit() {
  error.value = '';
  pending.value = true;
  try {
    const result = await api.post<LoginResult>('/auth/login', {
      username: username.value,
      password: password.value,
    });
    if (result.mfaRequired) {
      router.push({ name: 'mfa', query: { methods: (result.methods ?? []).join(',') } });
      return;
    }
    await refreshSession();
    router.push('/');
  } catch (e) {
    error.value = e instanceof ApiFailure ? e.message : 'Something went wrong.';
  } finally {
    pending.value = false;
  }
}
</script>

<template>
  <div class="flex min-h-screen items-center justify-center bg-bg px-4 text-text">
    <form novalidate class="w-full max-w-sm border border-border bg-panel p-6" @submit.prevent="onSubmit">
      <p class="font-mono text-sm font-semibold tracking-widest text-amber-text">AUTH TEMPLATE ADMIN</p>
      <p v-if="error" role="alert" class="mt-4 text-sm text-danger">{{ error }}</p>

      <label class="mt-6 block text-xs uppercase tracking-widest text-text-muted" for="username">Username</label>
      <input
        id="username"
        v-model="username"
        type="text"
        autocomplete="username"
        required
        class="mt-1 w-full border border-border bg-bg px-3 py-2 text-sm text-text"
      />

      <label class="mt-4 block text-xs uppercase tracking-widest text-text-muted" for="password">Password</label>
      <input
        id="password"
        v-model="password"
        type="password"
        autocomplete="current-password"
        required
        class="mt-1 w-full border border-border bg-bg px-3 py-2 text-sm text-text"
      />

      <button
        type="submit"
        :disabled="pending"
        class="mt-6 w-full border border-amber bg-amber py-2 text-sm font-semibold text-accent-ink disabled:opacity-50"
      >
        {{ pending ? 'Signing in…' : 'Sign in' }}
      </button>
    </form>
  </div>
</template>
