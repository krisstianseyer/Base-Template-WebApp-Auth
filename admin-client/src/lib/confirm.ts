import { reactive } from 'vue';

export interface ConfirmOptions {
  message: string;
  title?: string;
  /** When set, the admin must type this word before the action unlocks. */
  confirmWord?: string;
  confirmLabel?: string;
  tone?: 'danger' | 'warn';
  /** When set, a required free-text reason is collected and returned. */
  reasonLabel?: string;
}

export interface ConfirmResult {
  reason?: string;
}

export const confirmState = reactive({
  open: false,
  title: '',
  message: '',
  confirmWord: '',
  confirmLabel: 'Confirm',
  tone: 'danger' as 'danger' | 'warn',
  reasonLabel: null as string | null,
  word: '',
  reason: '',
});

let resolver: ((value: ConfirmResult | null) => void) | null = null;

export function confirmAction(options: ConfirmOptions | string): Promise<ConfirmResult | null> {
  const opts = typeof options === 'string' ? { message: options } : options;
  // Only one dialog exists, so a second call used to overwrite `resolver` and
  // leave the first promise pending forever — its caller's `await` never
  // settled. Supersede the earlier request explicitly instead.
  const superseded = resolver;
  resolver = null;
  superseded?.(null);
  Object.assign(confirmState, {
    title: '',
    confirmWord: '',
    confirmLabel: 'Confirm',
    tone: 'danger',
    reasonLabel: null,
    word: '',
    reason: '',
    ...opts,
    open: true,
  });
  return new Promise((resolve) => {
    resolver = resolve;
  });
}

export function confirmReady(): boolean {
  const wordOk =
    !confirmState.confirmWord ||
    confirmState.word.trim().toUpperCase() === confirmState.confirmWord.toUpperCase();
  const reasonOk = !confirmState.reasonLabel || confirmState.reason.trim().length > 0;
  return wordOk && reasonOk;
}

export function resolveConfirm(ok: boolean): void {
  if (ok && !confirmReady()) return;
  confirmState.open = false;
  const result = ok
    ? { reason: confirmState.reasonLabel ? confirmState.reason.trim() : undefined }
    : null;
  const resolve = resolver;
  resolver = null;
  confirmState.word = '';
  confirmState.reason = '';
  resolve?.(result);
}
