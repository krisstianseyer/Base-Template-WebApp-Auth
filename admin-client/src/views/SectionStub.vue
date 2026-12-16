<script setup lang="ts">
import { useRoute } from 'vue-router';

const route = useRoute();
const section = route.meta;
</script>

<template>
  <div class="rounded border border-border bg-panel p-8">
    <div class="flex items-center gap-2 font-mono text-xs uppercase tracking-widest text-amber-text">
      <span class="h-1.5 w-1.5 rounded-full bg-amber led-pulse" />
      Awaiting integration
    </div>
    <h2 class="mt-4 font-mono text-lg text-text">{{ section.code }} — {{ section.title }}</h2>
    <p class="mt-2 max-w-prose text-sm text-text-muted">{{ section.description }}</p>
  </div>
</template>
