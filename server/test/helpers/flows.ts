import { and, eq } from 'drizzle-orm';
import type { LightMyRequestResponse } from 'fastify';
import { emailVerificationTokens, userEmails } from '../../src/db/schema/index';
import type { TestApp } from './app';

export const ORIGIN = 'http://localhost:16000';

/** Default headers so CSRF origin checks pass on mutating requests. */
export function headers(cookie?: string): Record<string, string> {
  const h: Record<string, string> = { origin: ORIGIN, 'content-type': 'application/json' };
  if (cookie) h.cookie = cookie;
  return h;
}

export function sessionCookie(res: LightMyRequestResponse): string | undefined {
  const setCookie = res.cookies.find((c) => c.name === 'session');
  return setCookie ? `session=${setCookie.value}` : undefined;
}

export function pendingCookie(res: LightMyRequestResponse): string | undefined {
  const c = res.cookies.find((x) => x.name === 'mfa_pending');
  return c ? `mfa_pending=${c.value}` : undefined;
}

const TURNSTILE = '1x00000000000000000000AA';

export interface RegisteredUser {
  userId: string;
  username: string;
  email: string;
  password: string;
  cookie: string;
}

let counter = 0;

let ipCounter = 0;

/** Unique per-flow client IP so per-IP rate limits never collide across tests. */
export function nextIp(): string {
  ipCounter += 1;
  return `10.99.${Math.floor(ipCounter / 250)}.${(ipCounter % 250) + 1}`;
}

/** Register, verify the primary email, and log in. Returns a session cookie. */
export async function registerVerifyLogin(t: TestApp, overrides: Partial<{ username: string; email: string; password: string }> = {}): Promise<RegisteredUser> {
  counter += 1;
  const username = overrides.username ?? `user${counter}${Date.now() % 100000}`;
  const email = overrides.email ?? `${username}@example.com`;
  const password = overrides.password ?? 'correct horse battery';
  const ip = nextIp();

  const reg = await t.app.inject({
    method: 'POST',
    url: '/api/auth/register',
    remoteAddress: ip,
    headers: headers(),
    payload: { username, email, password, turnstileToken: TURNSTILE },
  });
  if (reg.statusCode !== 201) throw new Error(`register failed: ${reg.body}`);

  // Grab the verification token straight from the DB and verify.
  const [ue] = await t.db
    .select({ id: userEmails.id, userId: userEmails.userId })
    .from(userEmails)
    .where(eq(userEmails.email, email))
    .limit(1);
  const [tok] = await t.db
    .select({ id: emailVerificationTokens.id })
    .from(emailVerificationTokens)
    .where(eq(emailVerificationTokens.userEmailId, ue!.id))
    .limit(1);
  void tok;
  // We need the plaintext token; re-issue is hashed. Instead verify by direct update path:
  await t.db
    .update(userEmails)
    .set({ isVerified: true, verifiedAt: new Date() })
    .where(and(eq(userEmails.id, ue!.id)));

  const login = await t.app.inject({
    method: 'POST',
    url: '/api/auth/login',
    remoteAddress: ip,
    headers: headers(),
    payload: { username, password, turnstileToken: TURNSTILE },
  });
  if (login.statusCode !== 200) throw new Error(`login failed: ${login.body}`);
  const cookie = sessionCookie(login);
  if (!cookie) throw new Error('no session cookie');

  return { userId: ue!.userId, username, email, password, cookie };
}
