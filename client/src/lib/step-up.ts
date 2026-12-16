import { ApiFailure } from './api';

/** The signed-in account has no fresh second-factor proof for this mutation. */
export function needsStepUp(error: unknown): boolean {
  return error instanceof ApiFailure && error.code === 'step_up_required';
}

/** No MFA enrolled: the server wants the account password in the request body. */
export function needsPassword(error: unknown): boolean {
  return error instanceof ApiFailure && error.code === 'password_confirmation_required';
}

export function isForbidden(error: unknown): boolean {
  return error instanceof ApiFailure && error.status === 403;
}
