/**
 * Vue composables shared by the public and admin clients: an async-data helper
 * and the appearance preferences (theme, accent, zoom, font) that every SPA needs.
 */
import { reactive, ref, watch, type Ref } from 'vue';
import { ApiFailure } from './http';

export interface Async<T> {
  data: Ref<T | null>;
  error: Ref<string | null>;
  pending: Ref<boolean>;
  run: () => Promise<void>;
}

/** No caching, no dedupe, no retries — views that refetch call run() explicitly. */
export function useAsync<T>(fn: () => Promise<T>, immediate = true): Async<T> {
  const data = ref<T | null>(null) as Ref<T | null>;
  const error = ref<string | null>(null);
  const pending = ref(false);

  async function run() {
    pending.value = true;
    error.value = null;
    try {
      data.value = await fn();
    } catch (e) {
      error.value =
        e instanceof ApiFailure || e instanceof Error ? e.message : 'Something went wrong.';
    } finally {
      pending.value = false;
    }
  }

  if (immediate) void run();
  return { data, error, pending, run };
}

export type ThemePreference = 'light' | 'dark' | 'system';

export interface Preferences {
  theme: ThemePreference;
  accent: string;
  zoom: number;
  fontFamily: string;
  fontSize: number;
}

export const ACCENT_PRESETS: { name: string; value: string }[] = [
  { name: 'Amber', value: '#ffb020' },
  { name: 'Orange', value: '#ff8000' },
  { name: 'Blue', value: '#2563eb' },
  { name: 'Green', value: '#15803d' },
  { name: 'Violet', value: '#7c3aed' },
  { name: 'Rose', value: '#be123c' },
  { name: 'Slate', value: '#475569' },
];

export const FONT_FAMILY_PRESETS: { name: string; value: string }[] = [
  { name: 'Verdana', value: 'Verdana, Geneva, sans-serif' },
  { name: 'Inter', value: "'Inter', ui-sans-serif, system-ui, sans-serif" },
  { name: 'System', value: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" },
  { name: 'Georgia', value: "Georgia, 'Times New Roman', serif" },
  { name: 'Monospace', value: "ui-monospace, 'JetBrains Mono', 'Courier New', monospace" },
];

const DEFAULT_FONT_FAMILY = FONT_FAMILY_PRESETS[0]!.value;
const DEFAULTS: Preferences = {
  theme: 'system',
  accent: '#ff8000',
  zoom: 1,
  fontFamily: DEFAULT_FONT_FAMILY,
  fontSize: 16,
};
const MIN_ZOOM = 0.8;
const MAX_ZOOM = 1.6;
const MIN_FONT_SIZE = 12;
const MAX_FONT_SIZE = 22;

/** Relative luminance (WCAG 2.1) of a #rrggbb colour, or null if unparseable. */
export function relativeLuminance(hex: string): number | null {
  const value = hex.replace('#', '');
  if (!/^[0-9a-f]{6}$/i.test(value)) return null;
  const channel = (i: number) => {
    const c = parseInt(value.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
}

/** Luminance of the ink colour used on an accent surface (#111111). */
const INK_LUMINANCE = 0.00552;

/**
 * Accent text colour. The old rule switched to white above luminance 0.4, which
 * put white on mid-tone accents like the default orange (#ff8000): white on
 * that colour is 2.6:1, well under AA. Pick whichever ink actually wins instead
 * of guessing a cutoff — at the crossover both are ~4.5:1.
 */
export function contrastInk(hex: string): '#111111' | '#ffffff' {
  const luminance = relativeLuminance(hex);
  if (luminance === null) return '#ffffff';
  const onDark = (luminance + 0.05) / (INK_LUMINANCE + 0.05);
  const onLight = 1.05 / (luminance + 0.05);
  return onDark >= onLight ? '#111111' : '#ffffff';
}

function resolveTheme(theme: ThemePreference): 'light' | 'dark' {
  if (theme !== 'system') return theme;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

/** Push preferences onto <html> so CSS variables and the theme switch react. */
export function applyPreferences(prefs: Preferences): void {
  const root = document.documentElement;
  root.dataset.theme = resolveTheme(prefs.theme);
  root.dataset.themePreference = prefs.theme;
  root.style.setProperty('--accent', prefs.accent);
  root.style.setProperty('--accent-ink', contrastInk(prefs.accent));
  root.style.zoom = String(prefs.zoom);
  root.style.setProperty('--app-font', prefs.fontFamily);
  root.style.setProperty('--text-scale', String(prefs.fontSize / 16));
}

export interface PreferencesStore {
  prefs: Preferences;
  resolvedTheme: Ref<'light' | 'dark'>;
  setTheme: (theme: ThemePreference) => void;
  setAccent: (accent: string) => void;
  setZoom: (zoom: number) => void;
  setFontFamily: (fontFamily: string) => void;
  setFontSize: (fontSize: number) => void;
  zoomIn: () => void;
  zoomOut: () => void;
  resetZoom: () => void;
}

/**
 * Persisted appearance state plus Ctrl+wheel zoom. Used by both SPAs, with a
 * separate storage key each so the admin console keeps its own look. The default
 * font is Verdana; font size scales text without changing the stored zoom.
 */
const stores = new Map<string, PreferencesStore>();

export function usePreferences(
  storageKey = 'auth-template.prefs',
  defaults: { accent?: string } = {},
): PreferencesStore {
  const existing = stores.get(storageKey);
  if (existing) return existing;
  const initial: Preferences = { ...DEFAULTS, accent: defaults.accent ?? DEFAULTS.accent };
  const stored = (() => {
    try {
      const raw = localStorage.getItem(storageKey);
      if (!raw) return { ...initial };
      const parsed = JSON.parse(raw) as Partial<Preferences>;
      return {
        theme:
          parsed.theme === 'light' || parsed.theme === 'dark' ? parsed.theme : initial.theme,
        accent: typeof parsed.accent === 'string' ? parsed.accent : initial.accent,
        zoom:
          typeof parsed.zoom === 'number' && parsed.zoom >= MIN_ZOOM && parsed.zoom <= MAX_ZOOM
            ? parsed.zoom
            : initial.zoom,
        fontFamily: typeof parsed.fontFamily === 'string' ? parsed.fontFamily : initial.fontFamily,
        fontSize:
          typeof parsed.fontSize === 'number' &&
          parsed.fontSize >= MIN_FONT_SIZE &&
          parsed.fontSize <= MAX_FONT_SIZE
            ? parsed.fontSize
            : initial.fontSize,
      };
    } catch {
      return { ...initial };
    }
  })();

  const prefs = reactive<Preferences>(stored);
  const resolvedTheme = ref<'light' | 'dark'>(resolveTheme(prefs.theme));

  function persist(): void {
    try {
      localStorage.setItem(storageKey, JSON.stringify(prefs));
    } catch {
      // Private-mode storage failures must not break the app.
    }
  }

  applyPreferences(prefs);

  watch(
    () => [prefs.theme, prefs.accent, prefs.zoom, prefs.fontFamily, prefs.fontSize] as const,
    () => {
      resolvedTheme.value = resolveTheme(prefs.theme);
      applyPreferences(prefs);
      persist();
    },
  );

  const media = window.matchMedia?.('(prefers-color-scheme: dark)');
  media?.addEventListener?.('change', () => {
    if (prefs.theme !== 'system') return;
    resolvedTheme.value = resolveTheme(prefs.theme);
    applyPreferences(prefs);
  });

  function setTheme(theme: ThemePreference): void {
    prefs.theme = theme;
  }
  function setAccent(accent: string): void {
    prefs.accent = accent;
  }
  function setZoom(zoom: number): void {
    prefs.zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Number(zoom.toFixed(2))));
  }
  function setFontFamily(fontFamily: string): void {
    prefs.fontFamily = fontFamily;
  }
  function setFontSize(fontSize: number): void {
    prefs.fontSize = Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, Math.round(fontSize)));
  }

  window.addEventListener(
    'wheel',
    (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      setZoom(prefs.zoom - event.deltaY * 0.0015);
    },
    { passive: false },
  );

  const store: PreferencesStore = {
    prefs,
    resolvedTheme,
    setTheme,
    setAccent,
    setZoom,
    setFontFamily,
    setFontSize,
    zoomIn: () => setZoom(prefs.zoom + 0.1),
    zoomOut: () => setZoom(prefs.zoom - 0.1),
    resetZoom: () => setZoom(1),
  };
  stores.set(storageKey, store);
  return store;
}

// --- Step-up ----------------------------------------------------------------
// A mutation can fail with "prove your second factor again" at any time, so the
// retry logic lives here instead of in each app: `guarded()` opens the app's
// modal, waits for a proof, posts it, then replays the original request.

export type StepUpProof =
  | { method: 'totp' | 'email_otp' | 'recovery'; code: string }
  | { method: 'password'; password: string }
  | { method: 'webauthn'; response: unknown };

export type StepUpKind = 'mfa' | 'password';

export interface StepUpOptions {
  /** POST the proof to the app's step-up endpoint. */
  submit: (proof: StepUpProof) => Promise<unknown>;
}

export interface StepUpController {
  open: Ref<boolean>;
  kind: Ref<StepUpKind>;
  error: Ref<string | null>;
  pending: Ref<boolean>;
  submit: (proof: StepUpProof) => Promise<void>;
  cancel: () => void;
  guarded: <T>(fn: (extra?: { password?: string }) => Promise<T>) => Promise<T>;
}

function classifyStepUp(e: unknown): StepUpKind | null {
  const err = e as { status?: number; code?: string } | null;
  if (!err || err.status !== 403) return null;
  if (err.code === 'step_up_required' || err.code === 'mfa_stale') return 'mfa';
  if (err.code === 'password_confirmation_required') return 'password';
  return null;
}

export function useStepUp(opts: StepUpOptions): StepUpController {
  const open = ref(false);
  const kind = ref<StepUpKind>('mfa');
  const error = ref<string | null>(null);
  const pending = ref(false);
  let resolvePrompt: ((proof: StepUpProof | null) => void) | null = null;

  function finish(proof: StepUpProof | null): void {
    open.value = false;
    error.value = null;
    const resolve = resolvePrompt;
    resolvePrompt = null;
    resolve?.(proof);
  }

  async function submit(proof: StepUpProof): Promise<void> {
    pending.value = true;
    error.value = null;
    try {
      await opts.submit(proof);
      finish(proof);
    } catch (e) {
      error.value = e instanceof Error ? e.message : 'Verification failed.';
    } finally {
      pending.value = false;
    }
  }

  function cancel(): void {
    if (!pending.value) finish(null);
  }

  async function guarded<T>(fn: (extra?: { password?: string }) => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      const needs = classifyStepUp(e);
      if (!needs) throw e;
      kind.value = needs;
      error.value = null;
      open.value = true;
      const proof = await new Promise<StepUpProof | null>((resolve) => {
        resolvePrompt = resolve;
      });
      if (!proof) throw e;
      return fn(proof.method === 'password' ? { password: proof.password } : undefined);
    }
  }

  return { open, kind, error, pending, submit, cancel, guarded };
}
