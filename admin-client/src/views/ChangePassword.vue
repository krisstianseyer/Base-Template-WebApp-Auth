<script setup lang="ts">
import { ref } from 'vue';
import { useRouter } from 'vue-router';
import { api, ApiFailure } from '../lib/api';
import { refreshSession } from '../stores/session';

const currentPassword = ref('');
const newPassword = ref('');
const error = ref('');
const pending = ref(false);
const router = useRouter();

async function onSubmit() {
  error.value = '';
  pending.value = true;
  try {
    await api.post('/auth/change-password', {
      currentPassword: currentPassword.value,
      newPassword: newPassword.value,
    });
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
      <p class="font-mono text-sm font-semibold tracking-widest text-amber-text">SET A NEW PASSWORD</p>
      <p class="mt-2 text-sm text-text-muted">Your temporary password must be changed before continuing.</p>
      <p v-if="error" role="alert" class="mt-4 text-sm text-danger">{{ error }}</p>

      <label class="mt-4 block text-xs uppercase tracking-widest text-text-muted" for="current">
        Current password
      </label>
      <input
        id="current"
        v-model="currentPassword"
        type="password"
        autocomplete="current-password"
        required
        class="mt-1 w-full border border-border bg-bg px-3 py-2 text-sm text-text"
      />

      <label class="mt-4 block text-xs uppercase tracking-widest text-text-muted" for="new">New password</label>
      <input
        id="new"
        v-model="newPassword"
        type="password"
        autocomplete="new-password"
        required
        class="mt-1 w-full border border-border bg-bg px-3 py-2 text-sm text-text"
      />

      <button
        type="submit"
        :disabled="pending"
        class="mt-6 w-full border border-amber bg-amber py-2 text-sm font-semibold text-accent-ink disabled:opacity-50"
      >
        {{ pending ? 'Saving…' : 'Save and continue' }}
      </button>
    </form>
  </div>
</template>
