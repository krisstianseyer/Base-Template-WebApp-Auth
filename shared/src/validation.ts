import { z } from 'zod';

/**
 * Shared validation rules used by both the server (request validation) and the
 * Vue clients (form validation). Keep these in sync with the DB constraints.
 */

// Username: 3-32 chars, letters/digits/underscore/hyphen, must start with a letter or digit.
export const usernameSchema = z
  .string()
  .trim()
  .min(3, 'Username must be at least 3 characters')
  .max(32, 'Username must be at most 32 characters')
  .regex(
    /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/,
    'Username may contain letters, digits, underscores and hyphens'
  );

// Password: min 12, max 1024 (bound request size; documented in SECURITY.md).
export const passwordSchema = z
  .string()
  .min(12, 'Password must be at least 12 characters')
  .max(1024, 'Password must be at most 1024 characters');

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .email('Enter a valid email address')
  .max(254, 'Email address is too long');

// Turnstile token is opaque; presence-checked here, verified server-side.
export const turnstileTokenSchema = z.string().min(1, 'Captcha required').max(2048);

export const registerSchema = z.object({
  username: usernameSchema,
  email: emailSchema,
  password: passwordSchema,
  turnstileToken: turnstileTokenSchema,
  referralCode: z.string().max(64).optional(),
});

export const loginSchema = z.object({
  username: usernameSchema,
  password: z.string().min(1).max(1024),
  turnstileToken: turnstileTokenSchema,
});

export const forgotPasswordSchema = z.object({
  identifier: z.string().trim().min(1).max(254),
  sendToBackups: z.boolean().optional().default(false),
  turnstileToken: turnstileTokenSchema,
});

export const resetPasswordSchema = z.object({
  token: z.string().min(1).max(256),
  password: passwordSchema,
});

export const verifyEmailSchema = z.object({
  token: z.string().min(1).max(256),
});

export const totpCodeSchema = z
  .string()
  .trim()
  .regex(/^\d{6}$/, 'Enter the 6-digit code');

export const emailOtpCodeSchema = z
  .string()
  .trim()
  .regex(/^\d{8}$/, 'Enter the 8-digit code');

export const recoveryCodeSchema = z.string().trim().min(8).max(64);

export const addEmailSchema = z.object({
  email: emailSchema,
});

export const changeUsernameSchema = z.object({
  username: usernameSchema,
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(1024),
  newPassword: passwordSchema,
});
