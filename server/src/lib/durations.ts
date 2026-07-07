/** Central token/session lifetimes (see docs/auth-flows.md). Milliseconds. */
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

export const LIFETIMES = {
  emailVerification: 24 * HOUR,
  passwordReset: 30 * MINUTE,
  emailOtp: 10 * MINUTE,
  mfaPending: 10 * MINUTE,
  stepUpWindow: 5 * MINUTE,
  otpResendThrottle: 30_000,
  publicIdle: 14 * DAY,
  publicAbsolute: 30 * DAY,
  adminIdle: 30 * MINUTE,
  adminAbsolute: 12 * HOUR,
} as const;

export interface SessionLifetime {
  idleMs: number;
  absoluteMs: number;
}

export function sessionLifetime(kind: 'public' | 'admin'): SessionLifetime {
  return kind === 'admin'
    ? { idleMs: LIFETIMES.adminIdle, absoluteMs: LIFETIMES.adminAbsolute }
    : { idleMs: LIFETIMES.publicIdle, absoluteMs: LIFETIMES.publicAbsolute };
}
