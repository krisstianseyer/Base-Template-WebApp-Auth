<script setup lang="ts">
import { computed } from 'vue';
import { RouterView } from 'vue-router';
import AppShell from './components/AppShell.vue';
import { session } from './stores/session';

const authed = computed(
  () => !!session.status && !session.status.mustChangePassword && session.status.mfaEnrolled,
);
</script>

<template>
  <AppShell v-if="authed" />
  <RouterView v-else />
</template>
