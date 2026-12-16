<script setup lang="ts">
import { computed, ref } from 'vue';
import type { AdminUserRow, Page } from '@auth-template/shared';
import { api, ApiFailure } from '../lib/api';
import { usePagedQuery } from '../lib/paged';
import { withStepUp } from '../lib/stepUp';
import { confirmAction } from '../lib/confirm';
import { session } from '../stores/session';
import Pager from '../components/Pager.vue';

interface UserDetail {
  user: { id: string; username: string; role: string; status: string; mustChangePassword: boolean };
  emails: { email: string; isPrimary: boolean; isVerified: boolean }[];
  subscriptions: { id: string; planCode: string; status: string }[];
  payments: { id: string; amountCents: number; status: string; createdAt: string }[];
  credits: { id: string; amountCents: number; type: string; status: string }[];
}

const { q, page, pageSize, data, error, pending, load } = usePagedQuery<AdminUserRow>(
  ({ q: search, page: current, pageSize: size }) => {
    const params = new URLSearchParams({ q: search, page: String(current), pageSize: String(size) });
    return api.get<Page<AdminUserRow>>(`/users?${params.toString()}`);
  },
);

const rows = computed(() => data.value?.items ?? []);
const selectedId = ref<string | null>(null);
const detail = ref<UserDetail | null>(null);
const detailError = ref('');
const detailPending = ref(false);
const actionError = ref('');
const editingUsername = ref('');

const statusStyle: Record<string, string> = {
  active: 'bg-success',
  disabled: 'bg-danger',
  pending: 'bg-amber',
  deleted: 'bg-text-muted',
};
const dotFor = (status: string) => statusStyle[status] ?? 'bg-text-muted';
const isSelf = (username: string) => username === session.status?.username;

async function select(id: string): Promise<void> {
  selectedId.value = id;
  detail.value = null;
  detailError.value = '';
  detailPending.value = true;
  try {
    detail.value = await api.get<UserDetail>(`/users/${id}`);
    editingUsername.value = detail.value.user.username;
  } catch (e) {
    detailError.value = e instanceof ApiFailure ? e.message : 'Something went wrong.';
  } finally {
    detailPending.value = false;
  }
}

async function act(action: string, label: string, confirmWord?: string): Promise<void> {
  if (!selectedId.value || !detail.value) return;
  const username = detail.value.user.username;
  const confirmed = await confirmAction(
    confirmWord
      ? { message: `${label} for ${username}?`, confirmWord, confirmLabel: label }
      : `${label} for ${username}?`,
  );
  if (!confirmed) return;
  actionError.value = '';
  const id = selectedId.value;
  try {
    await withStepUp(() => api.post(`/users/${id}/${action}`));
    await Promise.all([load(), select(id)]);
  } catch (e) {
    actionError.value = e instanceof ApiFailure ? e.message : 'Something went wrong.';
  }
}

async function saveUsername(): Promise<void> {
  if (!selectedId.value) return;
  actionError.value = '';
  const id = selectedId.value;
  try {
    await withStepUp(() => api.post(`/users/${id}/edit`, { username: editingUsername.value }));
    await Promise.all([load(), select(id)]);
  } catch (e) {
    actionError.value = e instanceof ApiFailure ? e.message : 'Something went wrong.';
  }
}
</script>

<template>
  <div>
    <div class="mb-6 flex flex-wrap items-center justify-between gap-3">
      <div class="flex items-center gap-2 font-mono text-xs uppercase tracking-widest text-text-muted">
        <span class="h-1.5 w-1.5 rounded-full bg-amber" />
        USR — Users
      </div>
      <label class="flex items-center gap-2">
        <span class="sr-only">Search users by username or email</span>
        <input
          v-model="q"
          type="text"
          placeholder="Search username or email"
          class="w-64 rounded border border-border bg-panel px-3 py-1.5 text-sm text-text placeholder:text-text-muted focus:border-amber"
        />
      </label>
    </div>

    <p v-if="error" role="alert" class="mb-4 text-sm text-danger">{{ error }}</p>

    <div class="grid grid-cols-1 gap-4 lg:grid-cols-[1fr_360px]">
      <div class="overflow-x-auto rounded border border-border">
        <table class="w-full min-w-[640px] border-collapse text-sm" :aria-busy="pending">
          <thead>
            <tr class="border-b border-border bg-panel font-mono text-xs uppercase tracking-widest text-text-muted">
              <th class="px-4 py-2.5 text-left font-medium">Username</th>
              <th class="px-4 py-2.5 text-left font-medium">Email</th>
              <th class="px-4 py-2.5 text-left font-medium">Role</th>
              <th class="px-4 py-2.5 text-left font-medium">Status</th>
              <th class="px-4 py-2.5 text-left font-medium">Created</th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="pending">
              <td colspan="5" class="bg-panel px-4 py-8 text-center text-sm text-text-muted">Loading users…</td>
            </tr>
            <tr v-else-if="rows.length === 0">
              <td colspan="5" class="bg-panel px-4 py-8 text-center text-sm text-text-muted">
                {{ q ? 'No users match your search.' : 'No users yet.' }}
              </td>
            </tr>
            <template v-else>
              <tr
                v-for="user in rows"
                :key="user.id"
                class="cursor-pointer border-b border-border bg-panel last:border-b-0 hover:bg-panel-raised"
                :class="selectedId === user.id ? 'bg-panel-raised' : ''"
                tabindex="0"
                @click="select(user.id)"
                @keydown.enter.prevent="select(user.id)"
              >
                <td class="px-4 py-2.5 text-text">{{ user.username }}</td>
                <td class="px-4 py-2.5 font-mono text-xs text-text-muted">{{ user.email ?? '—' }}</td>
                <td class="px-4 py-2.5 font-mono text-text-muted">{{ user.role }}</td>
                <td class="px-4 py-2.5">
                  <span class="inline-flex items-center gap-1.5 font-mono text-xs uppercase text-text-muted">
                    <span class="h-1.5 w-1.5 rounded-full" :class="dotFor(user.status)" />
                    {{ user.status }}
                  </span>
                </td>
                <td class="px-4 py-2.5 font-mono tabular-nums text-text-muted">{{ user.createdAt.slice(0, 10) }}</td>
              </tr>
            </template>
          </tbody>
        </table>
      </div>

      <div class="rounded border border-border bg-panel p-5">
        <template v-if="selectedId">
          <p v-if="detailPending" class="text-sm text-text-muted">Loading account…</p>
          <p v-else-if="detailError" role="alert" class="text-sm text-danger">{{ detailError }}</p>
          <template v-else-if="detail">
            <p class="font-mono text-sm text-text">{{ detail.user.username }}</p>
            <p class="mt-1 font-mono text-xs uppercase tracking-widest text-text-muted">
              {{ detail.user.role }} · {{ detail.user.status }}
              <span v-if="detail.user.mustChangePassword"> · pw reset pending</span>
            </p>

            <p class="mt-3 font-mono text-xs uppercase tracking-widest text-text-muted">Emails</p>
            <ul v-if="detail.emails.length" class="mt-1 text-xs text-text-muted">
              <li v-for="e in detail.emails" :key="e.email">
                {{ e.email }} <span v-if="e.isPrimary" class="text-amber-text">(primary)</span>
                <span v-if="!e.isVerified">(unverified)</span>
              </li>
            </ul>
            <p v-else class="mt-1 text-xs text-text-muted">No email addresses.</p>

            <p v-if="actionError" role="alert" class="mt-3 text-sm text-danger">{{ actionError }}</p>

            <form class="mt-4" @submit.prevent="saveUsername">
              <label class="block">
                <span class="font-mono text-xs uppercase tracking-widest text-text-muted">Username</span>
                <span class="mt-1 flex gap-2">
                  <input
                    v-model="editingUsername"
                    type="text"
                    autocomplete="off"
                    class="w-full rounded border border-border bg-bg px-2 py-1 text-sm text-text focus:border-amber"
                  />
                  <button
                    type="submit"
                    class="shrink-0 rounded border border-amber px-2 text-xs text-amber-text hover:bg-amber hover:text-accent-ink"
                  >
                    Save
                  </button>
                </span>
              </label>
            </form>

            <div class="mt-4 flex flex-col gap-2">
              <button
                type="button"
                class="rounded border border-border px-3 py-2 text-left text-sm text-text hover:border-amber"
                @click="
                  act(
                    detail.user.status === 'disabled' ? 'enable' : 'disable',
                    detail.user.status === 'disabled' ? 'Enable account' : 'Disable account',
                  )
                "
              >
                {{ detail.user.status === 'disabled' ? 'Enable account' : 'Disable account' }}
              </button>
              <button
                type="button"
                class="rounded border border-border px-3 py-2 text-left text-sm text-text hover:border-amber"
                @click="act('force-password-reset', 'Force a password reset', 'RESET')"
              >
                Force password reset
              </button>
              <button
                type="button"
                class="rounded border border-border px-3 py-2 text-left text-sm text-text hover:border-amber"
                @click="act('reset-mfa', 'Reset MFA', 'RESET')"
              >
                Reset MFA
              </button>
              <button
                type="button"
                class="rounded border border-border px-3 py-2 text-left text-sm text-text hover:border-amber"
                @click="act('force-logout', 'Force sign-out')"
              >
                Force sign-out
              </button>
              <button
                v-if="detail.user.role !== 'admin'"
                type="button"
                class="rounded border border-border px-3 py-2 text-left text-sm text-text hover:border-amber"
                @click="act('promote', 'Promote to admin', 'PROMOTE')"
              >
                Promote to admin
              </button>
              <button
                v-else-if="!isSelf(detail.user.username)"
                type="button"
                class="rounded border border-border px-3 py-2 text-left text-sm text-text hover:border-amber"
                @click="act('demote', 'Demote from admin', 'DEMOTE')"
              >
                Demote from admin
              </button>
            </div>
          </template>
        </template>
        <p v-else class="text-sm text-text-muted">Select a user from the list to view account controls.</p>
      </div>
    </div>

    <Pager
      :page="page"
      :page-size="pageSize"
      :total="data?.total ?? 0"
      noun="users"
      @update:page="page = $event"
    />
  </div>
</template>
