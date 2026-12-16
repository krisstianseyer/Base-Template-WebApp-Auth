<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import AuthLayout from '../components/AuthLayout.vue';
import { api, errorMessage } from '../lib/api';

const route = useRoute();
const router = useRouter();

const token = typeof route.query.token === 'string' ? route.query.token : '';
const password = ref('');
const repeat = ref('');
const showPassword = ref(false);
const error = ref('');
const busy = ref(false);

const valid = computed(() => token.length > 0);

async function submit(): Promise<void> {
  if (busy.value) return;
  error.value = '';
  if (password.value !== repeat.value) {
    error.value = 'The two passwords do not match.';
    return;
  }
  busy.value = true;
  try {
    await api.post('/auth/reset-password', { token, password: password.value });
    await router.push({ name: 'signin' });
  } catch (e) {
    error.value = errorMessage(e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <AuthLayout title="New password" subtitle="This signs you out everywhere else.">
    <template v-if="!valid">
      <p class="panel-copy">This link is missing its token. Request a new reset email.</p>
      <RouterLink class="btn btn-red" to="/forgot-password">Request a new link</RouterLink>
    </template>

    <form v-else novalidate @submit.prevent="submit">
      <label class="field">
        <span class="label">New password</span>
        <span class="pw-wrap">
          <input
            v-model="password"
            :type="showPassword ? 'text' : 'password'"
            autocomplete="new-password"
            class="input"
            placeholder="12+ characters"
            required
            autofocus
          />
          <button type="button" class="reveal" @click="showPassword = !showPassword">
            {{ showPassword ? 'Hide' : 'Show' }}
          </button>
        </span>
        <span class="field-hint">At least 12 characters.</span>
      </label>
      <label class="field">
        <span class="label">New password again</span>
        <input
          v-model="repeat"
          :type="showPassword ? 'text' : 'password'"
          autocomplete="new-password"
          class="input"
          placeholder="Repeat it"
          required
        />
      </label>

      <p v-if="error" class="form-error" role="alert">{{ error }}</p>

      <button class="btn btn-red" type="submit" :disabled="busy">
        {{ busy ? 'Saving…' : 'Save new password' }}
      </button>
    </form>
  </AuthLayout>
</template>
