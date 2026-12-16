<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { loadStatus, status } from '../stores/status';

const checking = ref(false);

const message = computed(
  () => status.message || 'Auth Template is offline for scheduled maintenance. Please check back shortly.',
);

let poll: number | undefined;

async function refresh(): Promise<void> {
  await loadStatus(true);
  if (!status.maintenance) window.location.reload();
}

async function tryAgain(): Promise<void> {
  if (checking.value) return;
  checking.value = true;
  try {
    await refresh();
  } finally {
    checking.value = false;
  }
}

onMounted(() => {
  poll = window.setInterval(() => {
    void refresh();
  }, 30_000);
});

onBeforeUnmount(() => {
  if (poll !== undefined) window.clearInterval(poll);
});
</script>

<template>
  <main class="maintenance-page">
    <div class="maintenance-inner">
      <div class="brand maintenance-brand">
        <span class="hex" aria-hidden="true">AT</span>
        <span class="brand-name"><strong>AUTH</strong><span>Template</span></span>
      </div>

      <div class="maintenance-state">
        <span class="maintenance-dot" aria-hidden="true"></span>
        <span>Service paused</span>
        <span class="maintenance-code">503</span>
      </div>

      <h1 class="display maintenance-title">
        Offline for<br /><span class="accent">maintenance</span>
      </h1>
      <p class="maintenance-lede">
        Auth Template is being upgraded. Sign-in, billing and account pages resume as soon as the
        work is finished.
      </p>

      <section class="panel maintenance-panel">
        <div class="panel-head">
          <span class="t">Message from the team</span>
          <span class="maintenance-when">Admin notice</span>
        </div>
        <p class="maintenance-message">{{ message }}</p>
      </section>

      <div class="maintenance-actions">
        <button class="btn btn-red" type="button" :disabled="checking" @click="tryAgain">
          <span v-if="checking" class="spin" aria-hidden="true"></span>
          {{ checking ? 'Checking…' : 'Try again' }}
        </button>
      </div>

      <p class="maintenance-note">
        This status refreshes automatically every 30 seconds. You’ll be returned to the site as
        soon as maintenance clears.
      </p>
    </div>
  </main>
</template>

<style scoped>
.maintenance-page {
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 56px 24px;
  background: var(--surface-2);
}
.maintenance-inner {
  width: min(620px, 100%);
}
.maintenance-brand {
  margin-bottom: 44px;
}
.maintenance-brand .hex {
  width: 38px;
  height: 42px;
  font-size: calc(14px * var(--text-scale, 1));
}
.maintenance-brand .brand-name strong {
  font-size: calc(19px * var(--text-scale, 1));
}
.maintenance-state {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 0;
  border-top: 1px solid var(--border);
  border-bottom: 1px solid var(--border);
  font-family: var(--mono);
  font-size: calc(12px * var(--text-scale, 1));
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--muted);
}
.maintenance-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--accent);
  flex: none;
}
.maintenance-code {
  margin-left: auto;
  color: var(--muted-strong);
}
.maintenance-title {
  margin-top: 28px;
  font-size: clamp(calc(40px * var(--text-scale, 1)), 8vw, calc(68px * var(--text-scale, 1)));
}
.maintenance-lede {
  margin-top: 22px;
  max-width: 46ch;
  font-size: calc(15.5px * var(--text-scale, 1));
  line-height: 1.65;
  color: var(--muted);
}
.maintenance-panel {
  margin-top: 30px;
  box-shadow: inset 3px 0 0 var(--accent);
}
.maintenance-when {
  margin-left: auto;
  font-family: var(--mono);
  font-size: calc(12px * var(--text-scale, 1));
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--muted);
}
.maintenance-message {
  padding: 20px 18px 22px;
  font-size: calc(14.5px * var(--text-scale, 1));
  line-height: 1.65;
  color: var(--fg);
  white-space: pre-line;
  overflow-wrap: anywhere;
}
.maintenance-actions {
  margin-top: 26px;
}
.maintenance-actions .btn {
  min-height: 50px;
  padding: 0 26px;
}
.maintenance-actions .btn:disabled {
  opacity: 0.7;
  cursor: progress;
}
.maintenance-note {
  margin-top: 22px;
  max-width: 48ch;
  font-family: var(--mono);
  font-size: calc(12px * var(--text-scale, 1));
  line-height: 1.6;
  color: var(--muted);
}
@media (max-width: 720px) {
  .maintenance-page {
    padding: 36px 18px;
  }
  .maintenance-brand {
    margin-bottom: 30px;
  }
  .maintenance-title {
    margin-top: 24px;
  }
  .maintenance-message {
    padding: 18px 16px 20px;
  }
}
</style>
