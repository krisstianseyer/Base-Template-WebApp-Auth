<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';

interface TurnstileApi {
  render: (el: HTMLElement, options: Record<string, unknown>) => string;
  remove: (id: string) => void;
  reset: (id?: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const props = defineProps<{ theme?: 'auto' | 'light' | 'dark' }>();
const token = defineModel<string>({ default: '' });

const siteKey = import.meta.env.VITE_TURNSTILE_SITE_KEY as string | undefined;
const host = ref<HTMLElement | null>(null);
let widgetId: string | null = null;
let loading: Promise<void> | null = null;
let lastToken = '';

function loadScript(): Promise<void> {
  if (window.turnstile) return Promise.resolve();
  if (loading) return loading;
  loading = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('Turnstile could not load'));
    document.head.appendChild(script);
  });
  return loading;
}

function setToken(value: string): void {
  lastToken = value;
  token.value = value;
}

onMounted(async () => {
  if (!siteKey) return;
  try {
    await loadScript();
    if (!host.value || !window.turnstile) return;
    widgetId = window.turnstile.render(host.value, {
      sitekey: siteKey,
      theme: props.theme ?? 'auto',
      callback: (value: string) => setToken(value),
      'expired-callback': () => setToken(''),
      'error-callback': () => setToken(''),
    });
  } catch {
    setToken('');
  }
});

/**
 * Turnstile tokens are single-use, and a failed submit (or a retry after one)
 * would otherwise resend a token that the server has already rejected. Forms
 * clear the model after a failure; that clear is what re-arms the widget.
 */
watch(token, (value) => {
  if (value === '' && lastToken !== '' && widgetId && window.turnstile) {
    lastToken = '';
    window.turnstile.reset(widgetId);
  }
});

onBeforeUnmount(() => {
  if (widgetId && window.turnstile) window.turnstile.remove(widgetId);
});

defineExpose({
  reset: () => {
    lastToken = '';
    token.value = '';
    if (widgetId) window.turnstile?.reset(widgetId);
  },
});
</script>

<template>
  <div v-if="siteKey" ref="host" class="turnstile-slot" aria-label="Security check" />
</template>
