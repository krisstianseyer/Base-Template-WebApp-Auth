<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef } from 'vue';
import {
  ACCENT_PRESETS,
  FONT_FAMILY_PRESETS,
  usePreferences,
  type ThemePreference,
} from '@auth-template/shared/vue';

const { prefs, setTheme, setAccent, setFontFamily, setFontSize, zoomIn, zoomOut, resetZoom } =
  usePreferences('auth-template.admin.prefs', { accent: '#ffb020' });

const themes: { value: ThemePreference; label: string }[] = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'system', label: 'System' },
];

const open = ref(false);
const root = useTemplateRef<HTMLDivElement>('root');
const trigger = useTemplateRef<HTMLButtonElement>('trigger');

const zoomPercent = computed(() => Math.round(prefs.zoom * 100));

function isSelectedAccent(value: string): boolean {
  return prefs.accent.toLowerCase() === value.toLowerCase();
}

function close(): void {
  if (!open.value) return;
  open.value = false;
  trigger.value?.focus();
}

function toggle(): void {
  if (open.value) close();
  else open.value = true;
}

function chooseTheme(theme: ThemePreference): void {
  setTheme(theme);
  close();
}

function onFontFamilyChange(event: Event): void {
  setFontFamily((event.target as HTMLSelectElement).value);
}

function onPointerDown(event: PointerEvent): void {
  if (!open.value) return;
  const target = event.target;
  if (target instanceof Node && root.value?.contains(target)) return;
  close();
}

function onKeyDown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || !open.value) return;
  event.stopPropagation();
  close();
}

onMounted(() => {
  document.addEventListener('pointerdown', onPointerDown);
  document.addEventListener('keydown', onKeyDown);
});

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onPointerDown);
  document.removeEventListener('keydown', onKeyDown);
});
</script>

<template>
  <div ref="root" class="relative">
    <button
      ref="trigger"
      type="button"
      class="flex h-11 w-11 items-center justify-center rounded border border-border text-text-muted transition-colors hover:bg-panel-raised hover:text-text"
      aria-label="Appearance"
      aria-controls="appearance-panel"
      :aria-expanded="open"
      @click="toggle"
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.75"
        stroke-linecap="round"
        stroke-linejoin="round"
        class="h-5 w-5"
        aria-hidden="true"
      >
        <path d="M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z" />
        <path
          d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"
        />
      </svg>
    </button>

    <div
      v-if="open"
      id="appearance-panel"
      class="absolute top-full right-0 z-50 mt-2 w-80 rounded border border-border bg-panel p-4 text-text"
      role="dialog"
      aria-label="Appearance"
    >
      <p class="mb-2 font-mono text-xs tracking-wide text-text-muted">Theme</p>
      <div
        class="grid grid-cols-3 gap-0.5 rounded border border-border p-0.5"
        role="group"
        aria-label="Theme"
      >
        <button
          v-for="theme in themes"
          :key="theme.value"
          type="button"
          class="rounded px-2 py-1.5 text-xs transition-colors"
          :class="
            prefs.theme === theme.value
              ? 'bg-amber font-semibold text-accent-ink'
              : 'text-text-muted hover:bg-panel-raised hover:text-text'
          "
          :aria-pressed="prefs.theme === theme.value"
          @click="chooseTheme(theme.value)"
        >
          {{ theme.label }}
        </button>
      </div>

      <p class="mt-4 mb-2 font-mono text-xs tracking-wide text-text-muted">Accent</p>
      <div class="grid grid-cols-6 gap-2" role="group" aria-label="Accent">
        <button
          v-for="preset in ACCENT_PRESETS"
          :key="preset.value"
          type="button"
          class="flex h-10 w-10 items-center justify-center rounded-full"
          :class="
            isSelectedAccent(preset.value)
              ? 'ring-2 ring-text'
              : 'ring-1 ring-border hover:ring-text-muted'
          "
          :style="{ backgroundColor: preset.value }"
          :aria-label="`${preset.name} accent`"
          :aria-pressed="isSelectedAccent(preset.value)"
          @click="setAccent(preset.value)"
        >
          <svg
            v-if="isSelectedAccent(preset.value)"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2.5"
            stroke-linecap="round"
            stroke-linejoin="round"
            class="h-4 w-4 text-accent-ink"
            aria-hidden="true"
          >
            <path d="m5 12 4 4L19 6" />
          </svg>
        </button>
      </div>

      <div class="mt-4 border-t border-border pt-4">
        <p class="mb-2 font-mono text-xs tracking-wide text-text-muted">Font family</p>
        <select
          aria-label="Font family"
          class="w-full rounded border border-border bg-bg px-2 py-1.5 text-xs text-text"
          :value="prefs.fontFamily"
          @change="onFontFamilyChange"
        >
          <option
            v-for="font in FONT_FAMILY_PRESETS"
            :key="font.value"
            :value="font.value"
            class="bg-bg text-text"
          >
            {{ font.name }}
          </option>
        </select>

        <div class="mt-4 mb-2 flex items-center justify-between">
          <p class="font-mono text-xs tracking-wide text-text-muted">Font size</p>
          <button
            type="button"
            class="text-xs text-text-muted hover:text-text"
            @click="setFontSize(16)"
          >
            Reset
          </button>
        </div>
        <div class="flex items-center gap-2">
          <button
            type="button"
            class="flex h-9 w-9 items-center justify-center rounded border border-border text-sm text-text-muted transition-colors hover:bg-panel-raised hover:text-text"
            aria-label="Decrease font size"
            @click="setFontSize(prefs.fontSize - 1)"
          >
            −
          </button>
          <span
            class="flex-1 text-center font-mono text-xs tabular-nums text-text"
            aria-live="polite"
          >
            {{ prefs.fontSize }}px
          </span>
          <button
            type="button"
            class="flex h-9 w-9 items-center justify-center rounded border border-border text-sm text-text-muted transition-colors hover:bg-panel-raised hover:text-text"
            aria-label="Increase font size"
            @click="setFontSize(prefs.fontSize + 1)"
          >
            +
          </button>
        </div>

        <div class="mb-2 flex items-center justify-between">
          <p class="font-mono text-xs tracking-wide text-text-muted">Zoom</p>
          <button
            type="button"
            class="text-xs text-text-muted hover:text-text"
            @click="resetZoom"
          >
            Reset
          </button>
        </div>
        <div class="flex items-center gap-2">
          <button
            type="button"
            class="flex h-9 w-9 items-center justify-center rounded border border-border text-sm text-text-muted transition-colors hover:bg-panel-raised hover:text-text"
            aria-label="Zoom out"
            @click="zoomOut"
          >
            −
          </button>
          <span
            class="flex-1 text-center font-mono text-xs tabular-nums text-text"
            aria-live="polite"
          >
            {{ zoomPercent }}%
          </span>
          <button
            type="button"
            class="flex h-9 w-9 items-center justify-center rounded border border-border text-sm text-text-muted transition-colors hover:bg-panel-raised hover:text-text"
            aria-label="Zoom in"
            @click="zoomIn"
          >
            +
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
