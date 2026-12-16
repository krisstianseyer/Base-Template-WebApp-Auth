<script setup lang="ts">
import { computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { adminSections } from '../router/sections';
import { api } from '../lib/api';
import { useAsync } from '../lib/useAsync';
import { clearSession, session } from '../stores/session';
import AppearanceMenu from './AppearanceMenu.vue';
import ConfirmDialog from './ConfirmDialog.vue';
import StepUpDialog from './StepUpDialog.vue';

const route = useRoute();
const router = useRouter();

function signOut() {
  clearSession();
  router.push({ name: 'login' });
  void api.post('/auth/logout').catch(() => {});
}

interface Metrics {
  userCount: number;
  activeSubs: number;
  revenueCents: number;
  pendingCredits: number;
}

const metricsData = useAsync(() => api.get<{ metrics: Metrics }>('/metrics'));

function formatAmount(cents: number): string {
  return (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
}

const metrics = computed(() => {
  const m = metricsData.data.value?.metrics;
  return [
    { label: 'Users', value: m ? String(m.userCount) : '—' },
    { label: 'Active subs', value: m ? String(m.activeSubs) : '—' },
    { label: 'Revenue', value: m ? formatAmount(m.revenueCents) : '—' },
    { label: 'Pending credits', value: m ? String(m.pendingCredits) : '—' },
  ];
});

const host = computed(() => window.location.host || 'admin.example.com');
</script>

<template>
  <!-- The rail is the desktop shape. Under md it lies down into a scrolling strip
       rather than becoming a drawer nobody wants to tap open on every navigation. -->
  <div class="flex min-h-screen flex-col bg-bg text-text md:flex-row">
    <aside
      class="flex shrink-0 flex-col border-b border-border bg-panel md:w-60 md:border-r md:border-b-0"
    >
      <div class="border-b border-border px-5 py-5">
        <p class="font-mono text-sm font-semibold tracking-widest text-text">AUTH TEMPLATE</p>
        <p class="font-mono text-xs tracking-widest text-amber-text">ADMIN</p>
      </div>

      <nav class="flex flex-1 overflow-x-auto py-2 md:flex-col md:overflow-x-visible md:overflow-y-auto">
        <RouterLink
          v-for="section in adminSections"
          :key="section.code"
          :to="section.path"
          class="flex shrink-0 items-center gap-3 border-l-2 border-transparent px-5 py-2.5 text-sm whitespace-nowrap transition-colors hover:bg-panel-raised"
          :class="
            route.name === section.code
              ? 'border-amber bg-panel-raised text-text'
              : 'text-text-muted'
          "
        >
          <span
            class="h-1.5 w-1.5 shrink-0 rounded-full"
            :class="route.name === section.code ? 'bg-amber led-pulse' : 'bg-border'"
          />
          <span class="font-mono text-xs tracking-wider">{{ section.code }}</span>
          <span>{{ section.title }}</span>
        </RouterLink>
      </nav>

      <div class="hidden border-t border-border px-5 py-4 md:block">
        <button
          type="button"
          class="font-mono text-xs uppercase tracking-widest text-text-muted hover:text-danger"
          @click="signOut"
        >
          Sign out
        </button>
      </div>
    </aside>

    <div class="flex flex-1 flex-col">
      <header
        class="flex items-center justify-between gap-4 border-b border-border bg-panel px-4 py-3 font-mono text-xs text-text-muted md:px-8"
      >
        <span class="truncate">{{ host }}</span>
        <span class="flex shrink-0 items-center gap-2">
          <span class="h-1.5 w-1.5 rounded-full bg-success led-pulse" />
          {{ session.status?.username ?? 'SESSION OK' }}
          <AppearanceMenu class="ml-1" />
          <button type="button" class="ml-3 uppercase hover:text-danger md:hidden" @click="signOut">
            Sign out
          </button>
        </span>
      </header>

      <main class="flex-1 px-4 py-6 md:px-8 md:py-8">
        <div class="mb-8 grid grid-cols-2 gap-px overflow-hidden rounded border border-border bg-border lg:grid-cols-4">
          <div v-for="metric in metrics" :key="metric.label" class="bg-panel px-5 py-4">
            <p class="font-mono text-xs uppercase tracking-widest text-text-muted">
              {{ metric.label }}
            </p>
            <p class="mt-1.5 font-mono text-2xl tabular-nums text-text">{{ metric.value }}</p>
          </div>
        </div>

        <RouterView />
      </main>
    </div>

    <ConfirmDialog />
    <StepUpDialog />
  </div>
</template>
