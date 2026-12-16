import { useStepUp } from '@auth-template/shared/vue';
import { api } from './api';

/**
 * One controller for the whole admin app: any mutation that trips the server's
 * step-up gate opens the shared dialog, proves the factor, then replays it.
 */
export const stepUp = useStepUp({
  submit: (proof) => api.post('/auth/step-up', proof),
});

export const stepUpOpen = stepUp.open;
export const stepUpKind = stepUp.kind;
export const stepUpError = stepUp.error;
export const stepUpPending = stepUp.pending;
export const stepUpCancel = stepUp.cancel;
export const stepUpSubmit = stepUp.submit;

/** Replay `fn` after a fresh factor proof, if the server asks for one. */
export function withStepUp<T>(fn: (extra?: { password?: string }) => Promise<T>): Promise<T> {
  return stepUp.guarded(fn);
}
