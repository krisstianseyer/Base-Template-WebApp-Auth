<script setup lang="ts">
import { computed, useTemplateRef, watch } from 'vue';
import { confirmReady, confirmState, resolveConfirm } from '../lib/confirm';

const dialog = useTemplateRef<HTMLDialogElement>('dialog');
const wordInput = useTemplateRef<HTMLInputElement>('word');
const reasonInput = useTemplateRef<HTMLInputElement>('reason');

const requiresWord = computed(() => confirmState.confirmWord.length > 0);
const ready = computed(() => confirmReady());

watch(
  () => confirmState.open,
  (open) => {
    if (open) {
      dialog.value?.showModal();
      requestAnimationFrame(() => {
        if (requiresWord.value) wordInput.value?.focus();
        else if (confirmState.reasonLabel) reasonInput.value?.focus();
      });
    } else {
      dialog.value?.close();
    }
  },
);
</script>

<template>
  <dialog
    ref="dialog"
    class="m-auto w-full max-w-md rounded border border-border bg-panel p-6 text-text backdrop:bg-black/70"
    @cancel.prevent="resolveConfirm(false)"
  >
    <p class="font-mono text-xs uppercase tracking-widest" :class="confirmState.tone === 'warn' ? 'text-amber-text' : 'text-danger'">
      {{ confirmState.tone === 'warn' ? 'Confirm change' : 'Destructive action' }}
    </p>
    <h2 v-if="confirmState.title" class="mt-2 text-base text-text">{{ confirmState.title }}</h2>
    <p class="mt-2 text-sm whitespace-pre-line text-text-muted">{{ confirmState.message }}</p>

    <label v-if="confirmState.reasonLabel" class="mt-4 block">
      <span class="font-mono text-xs uppercase tracking-widest text-text-muted">
        {{ confirmState.reasonLabel }}
      </span>
      <input
        ref="reason"
        v-model="confirmState.reason"
        type="text"
        maxlength="200"
        required
        class="mt-1 w-full rounded border border-border bg-bg px-3 py-1.5 text-sm text-text focus:border-amber focus:outline-none"
      />
    </label>

    <label v-if="requiresWord" class="mt-4 block">
      <span class="font-mono text-xs uppercase tracking-widest text-text-muted">
        Type <span class="text-text">{{ confirmState.confirmWord }}</span> to continue
      </span>
      <input
        ref="word"
        v-model="confirmState.word"
        type="text"
        autocomplete="off"
        spellcheck="false"
        class="mt-1 w-full rounded border border-border bg-bg px-3 py-1.5 font-mono text-sm text-text focus:border-amber focus:outline-none"
      />
    </label>

    <div class="mt-6 flex justify-end gap-3 text-sm">
      <button type="button" class="text-text-muted hover:text-text" @click="resolveConfirm(false)">
        Cancel
      </button>
      <button
        type="button"
        :disabled="!ready"
        class="rounded border px-3 py-1 disabled:cursor-not-allowed disabled:opacity-40"
        :class="
          confirmState.tone === 'warn'
            ? 'border-amber text-amber-text hover:bg-amber hover:text-accent-ink'
            : 'border-danger text-danger hover:bg-danger hover:text-bg'
        "
        @click="resolveConfirm(true)"
      >
        {{ confirmState.confirmLabel }}
      </button>
    </div>
  </dialog>
</template>
