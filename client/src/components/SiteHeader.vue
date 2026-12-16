<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { usePreferences } from '@auth-template/shared/vue';
import { session } from '../stores/session';

const route = useRoute();
const { resolvedTheme, setTheme } = usePreferences();
const open = ref(false);

watch(
  () => route.fullPath,
  () => {
    open.value = false;
  },
);

function toggleTheme(): void {
  setTheme(resolvedTheme.value === 'dark' ? 'light' : 'dark');
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') open.value = false;
}

onMounted(() => document.addEventListener('keydown', onKeydown));
onBeforeUnmount(() => document.removeEventListener('keydown', onKeydown));

const links = [
  { label: 'Features', to: '/#features' },
  { label: 'Screenshots', to: '/#screenshots' },
  { label: 'Pricing', to: '/#pricing' },
];
</script>

<template>
  <header class="site-header">
    <div class="wrap">
      <RouterLink class="brand" to="/">
        <span class="hex">AT</span>
        <span class="brand-name"><strong>AUTH</strong></span>
      </RouterLink>

      <nav class="nav-center" aria-label="Primary">
        <RouterLink v-for="link in links" :key="link.to" :to="link.to">{{ link.label }}</RouterLink>
      </nav>

      <div class="header-actions">
        <button
          class="icon-btn"
          type="button"
          :aria-label="`Switch to ${resolvedTheme === 'dark' ? 'light' : 'dark'} theme`"
          :title="`Switch to ${resolvedTheme === 'dark' ? 'light' : 'dark'} theme`"
          @click="toggleTheme"
        >
          <svg
            v-if="resolvedTheme === 'dark'"
            width="17"
            height="17"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.6"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="4.2" />
            <path
              d="M12 2v2.4M12 19.6V22M2 12h2.4M19.6 12H22M4.9 4.9l1.7 1.7M17.4 17.4l1.7 1.7M19.1 4.9l-1.7 1.7M6.6 17.4l-1.7 1.7"
            />
          </svg>
          <svg
            v-else
            width="17"
            height="17"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.6"
            aria-hidden="true"
          >
            <path d="M21 12.8A8.5 8.5 0 1 1 11.2 3a6.6 6.6 0 0 0 9.8 9.8Z" />
          </svg>
        </button>

        <RouterLink v-if="session.user" class="btn btn-red" to="/app">Open app</RouterLink>
        <template v-else>
          <RouterLink class="btn btn-outline-light" to="/signin">Log in</RouterLink>
          <RouterLink class="btn btn-red" to="/signup">Sign up free</RouterLink>
        </template>

        <button
          class="nav-toggle"
          type="button"
          :aria-expanded="open"
          aria-controls="mobile-nav"
          aria-label="Menu"
          @click="open = !open"
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
            <path v-if="open" d="M6 6l12 12M18 6L6 18" />
            <path v-else d="M4 7h16M4 12h16M4 17h16" />
          </svg>
        </button>
      </div>
    </div>

    <nav id="mobile-nav" class="mobile-nav" :class="{ 'is-open': open }" aria-label="Mobile">
      <RouterLink v-for="link in links" :key="link.to" :to="link.to">{{ link.label }}</RouterLink>
      <RouterLink v-if="session.user" to="/app">Open app</RouterLink>
      <template v-else>
        <RouterLink to="/signin">Log in</RouterLink>
        <RouterLink to="/signup">Sign up free</RouterLink>
      </template>
      <button type="button" class="mobile-note" @click="toggleTheme">
        Switch to {{ resolvedTheme === 'dark' ? 'light' : 'dark' }} theme
      </button>
    </nav>
  </header>
</template>

<style scoped>
button.mobile-note {
  margin-top: 12px;
  padding: 0;
  border: 0;
  background: none;
  text-align: left;
  cursor: pointer;
}
</style>
