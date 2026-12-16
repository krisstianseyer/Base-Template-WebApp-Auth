<script setup lang="ts">
import { ref, watch } from 'vue';
import { api, ApiFailure } from '../lib/api';
import { useAsync } from '../lib/useAsync';
import { withStepUp } from '../lib/stepUp';
import { confirmAction } from '../lib/confirm';

interface MaintenanceState {
  enabled: boolean;
  message: string | null;
}

interface Retention {
  sessionRetentionDays: number;
  tokenRetentionDays: number;
  webhookRetentionDays: number;
}

const maintenance = useAsync(() => api.get<MaintenanceState>('/maintenance-mode'));
const message = ref('');
const maintenanceError = ref('');
const maintenanceSaved = ref(false);
const maintenancePending = ref(false);

watch(
  () => maintenance.data.value,
  (state) => {
    if (state) message.value = state.message ?? '';
  },
  { immediate: true },
);

async function setMaintenance(enabled: boolean): Promise<void> {
  maintenanceError.value = '';
  maintenanceSaved.value = false;
  const confirmed = enabled
    ? await confirmAction({
        title: 'Enable maintenance mode',
        message: 'Take the public app offline for everyone except signed-in admins?',
        confirmWord: 'MAINTENANCE',
        confirmLabel: 'Enable maintenance mode',
        tone: 'warn',
      })
    : await confirmAction('Turn maintenance mode off?');
  if (!confirmed) return;
  maintenancePending.value = true;
  try {
    await withStepUp(() =>
      api.put('/maintenance-mode', { enabled, message: message.value.trim() || undefined }),
    );
    maintenanceSaved.value = true;
    await maintenance.run();
  } catch (e) {
    maintenanceError.value = e instanceof ApiFailure ? e.message : 'Something went wrong.';
  } finally {
    maintenancePending.value = false;
  }
}

async function saveMessage(): Promise<void> {
  if (!maintenance.data.value) return;
  if (!(await confirmAction('Save the maintenance message?'))) return;
  maintenanceError.value = '';
  maintenanceSaved.value = false;
  maintenancePending.value = true;
  try {
    await withStepUp(() =>
      api.put('/maintenance-mode', {
        enabled: maintenance.data.value?.enabled ?? false,
        message: message.value.trim() || undefined,
      }),
    );
    maintenanceSaved.value = true;
    await maintenance.run();
  } catch (e) {
    maintenanceError.value = e instanceof ApiFailure ? e.message : 'Something went wrong.';
  } finally {
    maintenancePending.value = false;
  }
}

// --- Retention --------------------------------------------------------------
const retention = useAsync(() => api.get<{ retention: Retention }>('/retention'));
const retentionForm = ref<Retention>({
  sessionRetentionDays: 1,
  tokenRetentionDays: 1,
  webhookRetentionDays: 1,
});
const retentionError = ref('');
const retentionSaved = ref(false);
const retentionPending = ref(false);

watch(
  () => retention.data.value,
  (value) => {
    if (value?.retention) retentionForm.value = { ...value.retention };
  },
  { immediate: true },
);

function retentionDecreased(next: Retention, previous: Retention): boolean {
  return (
    next.sessionRetentionDays < previous.sessionRetentionDays ||
    next.tokenRetentionDays < previous.tokenRetentionDays ||
    next.webhookRetentionDays < previous.webhookRetentionDays
  );
}

async function saveRetention(): Promise<void> {
  retentionError.value = '';
  retentionSaved.value = false;
  const next = { ...retentionForm.value };
  const values = [next.sessionRetentionDays, next.tokenRetentionDays, next.webhookRetentionDays];
  if (values.some((value) => !Number.isInteger(value) || value < 1 || value > 3650)) {
    retentionError.value = 'Retention must be a whole number of days between 1 and 3650.';
    return;
  }

  const previous = retention.data.value?.retention ?? null;
  const confirmed =
    previous && retentionDecreased(next, previous)
      ? await confirmAction({
          title: 'Shorten retention',
          message: 'Shortening retention permanently deletes older data. Continue?',
          confirmWord: 'RETENTION',
          confirmLabel: 'Save retention',
          tone: 'warn',
        })
      : await confirmAction('Save retention policy?');
  if (!confirmed) return;

  retentionPending.value = true;
  try {
    await withStepUp(() => api.put('/retention', next));
    retentionSaved.value = true;
    await retention.run();
  } catch (e) {
    retentionError.value = e instanceof ApiFailure ? e.message : 'Something went wrong.';
  } finally {
    retentionPending.value = false;
  }
}
</script>

<template>
  <div>
    <div class="mb-6 flex items-center gap-2 font-mono text-xs uppercase tracking-widest text-text-muted">
      <span class="h-1.5 w-1.5 rounded-full bg-amber" />
      CFG — Config
    </div>

    <p v-if="maintenance.error.value" role="alert" class="mb-4 text-sm text-danger">
      {{ maintenance.error.value }}
    </p>

    <div class="max-w-2xl rounded border border-border bg-panel p-6">
      <div class="flex items-start justify-between gap-6">
        <div>
          <p class="text-sm text-text">Maintenance mode</p>
          <p class="mt-1 text-sm text-text-muted">
            Takes the public app offline for everyone except signed-in admins.
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-label="Maintenance mode"
          :aria-checked="!!maintenance.data.value?.enabled"
          :disabled="maintenancePending"
          class="relative h-6 w-11 shrink-0 rounded-full border transition-colors disabled:opacity-50"
          :class="maintenance.data.value?.enabled ? 'border-amber bg-amber/20' : 'border-border bg-bg'"
          @click="setMaintenance(!maintenance.data.value?.enabled)"
        >
          <span
            class="absolute top-0.5 h-4 w-4 rounded-full transition-transform"
            :class="maintenance.data.value?.enabled ? 'translate-x-[22px] bg-amber' : 'translate-x-0.5 bg-text-muted'"
          />
        </button>
      </div>

      <label class="mt-5 block">
        <span class="font-mono text-xs uppercase tracking-widest text-text-muted">Maintenance message</span>
        <textarea
          v-model="message"
          rows="3"
          maxlength="500"
          class="mt-1 w-full rounded border border-border bg-bg px-3 py-2 text-sm text-text focus:border-amber"
        />
      </label>

      <p v-if="maintenanceError" role="alert" class="mt-3 text-sm text-danger">{{ maintenanceError }}</p>
      <p v-if="maintenanceSaved" class="mt-3 text-sm text-success">Saved.</p>

      <button
        v-if="maintenance.data.value?.enabled"
        type="button"
        :disabled="maintenancePending"
        class="mt-3 rounded border border-amber px-3 py-1.5 text-sm text-amber-text hover:bg-amber hover:text-accent-ink disabled:opacity-50"
        @click="saveMessage"
      >
        Save message
      </button>
    </div>

    <div class="mt-6 max-w-2xl rounded border border-border bg-panel p-6">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p class="text-sm text-text">Retention policy</p>
          <p class="mt-1 text-sm text-text-muted">
            Days of history kept for sessions, tokens, and webhook deliveries. Shortening it deletes
            older rows permanently.
          </p>
        </div>
        <p v-if="retention.pending.value" class="font-mono text-xs uppercase tracking-widest text-text-muted">
          Loading…
        </p>
      </div>

      <p v-if="retention.error.value" role="alert" class="mt-3 text-sm text-danger">
        {{ retention.error.value }}
      </p>

      <form class="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3" @submit.prevent="saveRetention">
        <label class="flex flex-col gap-1">
          <span class="font-mono text-xs uppercase tracking-widest text-text-muted">Sessions (days)</span>
          <input
            v-model.number="retentionForm.sessionRetentionDays"
            type="number"
            min="1"
            max="3650"
            step="1"
            required
            class="rounded border border-border bg-bg px-3 py-1.5 text-sm text-text focus:border-amber"
          />
        </label>
        <label class="flex flex-col gap-1">
          <span class="font-mono text-xs uppercase tracking-widest text-text-muted">Tokens (days)</span>
          <input
            v-model.number="retentionForm.tokenRetentionDays"
            type="number"
            min="1"
            max="3650"
            step="1"
            required
            class="rounded border border-border bg-bg px-3 py-1.5 text-sm text-text focus:border-amber"
          />
        </label>
        <label class="flex flex-col gap-1">
          <span class="font-mono text-xs uppercase tracking-widest text-text-muted">Webhooks (days)</span>
          <input
            v-model.number="retentionForm.webhookRetentionDays"
            type="number"
            min="1"
            max="3650"
            step="1"
            required
            class="rounded border border-border bg-bg px-3 py-1.5 text-sm text-text focus:border-amber"
          />
        </label>

        <p v-if="retentionError" role="alert" class="text-sm text-danger sm:col-span-3">{{ retentionError }}</p>
        <p v-if="retentionSaved" class="text-sm text-success sm:col-span-3">Saved.</p>

        <button
          type="submit"
          :disabled="retentionPending"
          class="rounded border border-amber px-3 py-1.5 text-sm text-amber-text hover:bg-amber hover:text-accent-ink disabled:opacity-50 sm:col-span-3 sm:w-fit"
        >
          {{ retentionPending ? 'Saving…' : 'Save retention' }}
        </button>
      </form>
    </div>
  </div>
</template>
