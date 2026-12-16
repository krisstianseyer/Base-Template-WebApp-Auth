<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import type { AdminBroadcast } from '@auth-template/shared';
import { api, ApiFailure } from '../lib/api';
import { useAsync } from '../lib/useAsync';
import { withStepUp } from '../lib/stepUp';
import { confirmAction } from '../lib/confirm';

type SendMode = '5' | '15' | '60' | 'custom';

const subject = ref('');
const body = ref('');
const sendMode = ref<SendMode>('5');
const scheduleAt = ref('');
const sendError = ref('');
const sentMessage = ref('');
const sending = ref(false);
const cancelError = ref('');
const cancellingId = ref<string | null>(null);

const audience = useAsync(() => api.get<{ count: number }>('/broadcast/audience'));
const history = useAsync(() => api.get<{ items: AdminBroadcast[] }>('/broadcasts?limit=25'), false);
void history.run();

const rows = computed(() => history.data.value?.items ?? []);

function localInput(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Round up so the earliest valid local time is never a hair under the 5-minute lead. */
function minScheduleValue(): string {
  const date = new Date(Date.now() + 5 * 60_000);
  date.setSeconds(0, 0);
  return localInput(new Date(date.getTime() + 60_000));
}

const minSchedule = ref(minScheduleValue());

watch(sendMode, (mode) => {
  if (mode !== 'custom') return;
  minSchedule.value = minScheduleValue();
  if (!scheduleAt.value || scheduleAt.value < minSchedule.value) scheduleAt.value = minSchedule.value;
});

const sendAtIso = computed<string | null>(() => {
  if (sendMode.value === 'custom') {
    if (!scheduleAt.value) return null;
    const date = new Date(scheduleAt.value);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  const minutes = Number(sendMode.value);
  return new Date(Date.now() + minutes * 60_000).toISOString();
});

const statusStyle: Record<AdminBroadcast['status'], string> = {
  scheduled: 'border-amber text-amber-text',
  sending: 'border-amber text-amber-text',
  sent: 'border-success text-success',
  cancelled: 'border-border text-text-muted',
  failed: 'border-danger text-danger',
};

function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

async function send(): Promise<void> {
  sendError.value = '';
  sentMessage.value = '';
  if (!subject.value.trim() || !body.value.trim()) {
    sendError.value = 'Subject and message are required.';
    return;
  }
  const iso = sendAtIso.value;
  if (!iso) {
    sendError.value = 'Choose a valid schedule time.';
    return;
  }
  if (sendMode.value === 'custom' && new Date(iso).getTime() < Date.now() + 5 * 60_000) {
    sendError.value = 'Schedule at least 5 minutes from now.';
    return;
  }

  const count = audience.data.value?.count ?? 0;
  const whenLabel = `on ${formatDateTime(iso)}`;
  const confirmed = await confirmAction({
    title: 'Send broadcast',
    message: `Subject: ${subject.value.trim()}\n\nRecipients: ${count}\nSend ${whenLabel}?\n\nThis cannot be undone once it starts.`,
    confirmWord: 'SEND',
    confirmLabel: 'Send',
  });
  if (!confirmed) return;

  sending.value = true;
  try {
    const result = await withStepUp(() =>
      api.post<{ id: string; sendAt: string }>('/broadcast', {
        subject: subject.value.trim(),
        bodyText: body.value,
        sendAt: iso,
      }),
    );
    sentMessage.value = `Queued for ${formatDateTime(result.sendAt)}.`;
    subject.value = '';
    body.value = '';
    sendMode.value = '5';
    scheduleAt.value = '';
    await history.run();
  } catch (e) {
    sendError.value = e instanceof ApiFailure ? e.message : 'Something went wrong.';
  } finally {
    sending.value = false;
  }
}

async function cancelBroadcast(item: AdminBroadcast): Promise<void> {
  const confirmed = await confirmAction({
    message: `Cancel broadcast “${item.subject}”?`,
    confirmWord: 'CANCEL',
    confirmLabel: 'Cancel broadcast',
  });
  if (!confirmed) return;
  cancelError.value = '';
  cancellingId.value = item.id;
  try {
    await withStepUp(() => api.post(`/broadcasts/${item.id}/cancel`));
    await history.run();
  } catch (e) {
    cancelError.value = e instanceof ApiFailure ? e.message : 'Something went wrong.';
  } finally {
    cancellingId.value = null;
  }
}

// Poll while anything is still scheduled so a send flips to "sent" without a reload.
let poll: ReturnType<typeof setInterval> | undefined;
function stopPolling(): void {
  if (poll) {
    clearInterval(poll);
    poll = undefined;
  }
}
watch(
  () => history.data.value,
  (value) => {
    const hasScheduled = (value?.items ?? []).some((item) => item.status === 'scheduled');
    if (hasScheduled && !poll) {
      poll = setInterval(() => {
        void history.run();
      }, 15_000);
    } else if (!hasScheduled) {
      stopPolling();
    }
  },
  { immediate: true },
);
onUnmounted(stopPolling);
</script>

<template>
  <div>
    <div class="mb-6 flex items-center gap-2 font-mono text-xs uppercase tracking-widest text-text-muted">
      <span class="h-1.5 w-1.5 rounded-full bg-amber" />
      BRD — Broadcast
    </div>

    <div class="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <div class="rounded border border-border bg-panel p-6">
        <p class="text-sm text-text-muted">
          Sends one email to every user —
          <span class="font-mono tabular-nums text-text">{{ audience.data.value?.count ?? '—' }}</span>
          recipients in the audience. There's no undo once it's sent.
        </p>
        <p v-if="audience.error.value" role="alert" class="mt-3 text-sm text-danger">
          {{ audience.error.value }}
        </p>

        <p v-if="sendError" role="alert" class="mt-4 text-sm text-danger">{{ sendError }}</p>
        <p v-if="sentMessage" class="mt-4 text-sm text-success">{{ sentMessage }}</p>

        <form class="mt-5 flex flex-col gap-4" @submit.prevent="send">
          <label class="flex flex-col gap-1">
            <span class="font-mono text-xs uppercase tracking-widest text-text-muted">Subject</span>
            <input
              v-model="subject"
              type="text"
              maxlength="200"
              required
              class="rounded border border-border bg-bg px-3 py-2 text-sm text-text focus:border-amber"
            />
          </label>
          <label class="flex flex-col gap-1">
            <span class="font-mono text-xs uppercase tracking-widest text-text-muted">Message</span>
            <textarea
              v-model="body"
              rows="8"
              maxlength="20000"
              required
              class="rounded border border-border bg-bg px-3 py-2 text-sm text-text focus:border-amber"
            />
          </label>
          <label class="flex flex-col gap-1">
            <span class="font-mono text-xs uppercase tracking-widest text-text-muted">Send time</span>
            <select
              v-model="sendMode"
              class="rounded border border-border bg-bg px-3 py-2 text-sm text-text focus:border-amber"
            >
              <option value="5">Send in 5 minutes</option>
              <option value="15">Send in 15 minutes</option>
              <option value="60">Send in 60 minutes</option>
              <option value="custom">Schedule for…</option>
            </select>
          </label>
          <label v-if="sendMode === 'custom'" class="flex flex-col gap-1">
            <span class="font-mono text-xs uppercase tracking-widest text-text-muted">Schedule for</span>
            <input
              v-model="scheduleAt"
              type="datetime-local"
              :min="minSchedule"
              required
              class="rounded border border-border bg-bg px-3 py-2 text-sm text-text focus:border-amber"
            />
          </label>
          <button
            type="submit"
            :disabled="sending"
            class="self-start rounded border border-danger px-4 py-2 font-mono text-xs uppercase tracking-widest text-danger hover:bg-danger hover:text-bg disabled:opacity-50"
          >
            {{ sending ? 'Sending…' : `Send to ${audience.data.value?.count ?? '—'} users` }}
          </button>
        </form>
      </div>

      <div class="rounded border border-border bg-panel p-6">
        <p class="font-mono text-xs uppercase tracking-widest text-text-muted">Preview</p>
        <p class="mt-4 border-b border-border pb-3 text-base text-text">
          {{ subject.trim() || 'No subject yet' }}
        </p>
        <p class="mt-3 min-h-[12rem] text-sm whitespace-pre-line text-text-muted">
          {{ body.trim() || 'Nothing to preview yet.' }}
        </p>
      </div>
    </div>

    <div class="mt-8">
      <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
        <p class="font-mono text-xs uppercase tracking-widest text-text-muted">Recent broadcasts</p>
        <p v-if="history.pending.value" class="font-mono text-xs uppercase tracking-widest text-text-muted">
          Loading…
        </p>
      </div>

      <p v-if="history.error.value" role="alert" class="mb-3 text-sm text-danger">{{ history.error.value }}</p>
      <p v-if="cancelError" role="alert" class="mb-3 text-sm text-danger">{{ cancelError }}</p>

      <div class="overflow-x-auto rounded border border-border">
        <table class="w-full min-w-[720px] border-collapse text-sm" :aria-busy="history.pending.value">
          <thead>
            <tr class="border-b border-border bg-panel font-mono text-xs uppercase tracking-widest text-text-muted">
              <th class="px-4 py-2.5 text-left font-medium">Subject</th>
              <th class="px-4 py-2.5 text-left font-medium">Status</th>
              <th class="px-4 py-2.5 text-left font-medium">Send at</th>
              <th class="px-4 py-2.5 text-right font-medium">Recipients</th>
              <th class="px-4 py-2.5 text-right font-medium">Action</th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="history.pending.value && rows.length === 0">
              <td colspan="5" class="bg-panel px-4 py-8 text-center text-sm text-text-muted">
                Loading broadcasts…
              </td>
            </tr>
            <tr v-else-if="rows.length === 0">
              <td colspan="5" class="bg-panel px-4 py-8 text-center text-sm text-text-muted">
                No broadcasts sent yet.
              </td>
            </tr>
            <template v-else>
              <tr v-for="item in rows" :key="item.id" class="border-b border-border bg-panel last:border-b-0">
                <td class="px-4 py-2.5 text-text">{{ item.subject }}</td>
                <td class="px-4 py-2.5">
                  <span
                    class="inline-block rounded border px-2 py-0.5 font-mono text-[10px] uppercase tracking-widest"
                    :class="statusStyle[item.status] ?? 'border-border text-text-muted'"
                  >
                    {{ item.status }}
                  </span>
                </td>
                <td class="px-4 py-2.5 font-mono tabular-nums text-text-muted">
                  {{ formatDateTime(item.sendAt) }}
                </td>
                <td class="px-4 py-2.5 text-right font-mono tabular-nums text-text-muted">
                  {{ item.recipientCount ?? '—' }}
                </td>
                <td class="px-4 py-2.5 text-right">
                  <button
                    v-if="item.status === 'scheduled' || item.status === 'failed' || item.status === 'sending'"
                    type="button"
                    :disabled="cancellingId === item.id"
                    class="rounded border border-border px-2.5 py-1 font-mono text-xs uppercase tracking-wide text-danger hover:border-danger disabled:opacity-50"
                    @click="cancelBroadcast(item)"
                  >
                    Cancel
                  </button>
                  <span v-else class="font-mono text-xs text-text-muted">—</span>
                </td>
              </tr>
            </template>
          </tbody>
        </table>
      </div>
    </div>
  </div>
</template>
