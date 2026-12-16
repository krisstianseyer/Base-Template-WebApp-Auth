import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { emailVerificationTokens, userEmails, users } from '../../src/db/schema/index';
import { hashToken } from '../../src/lib/crypto';
import {
  createTestApp,
  resetDatabase,
  closeTestApp,
  isPostgresReachable,
  type TestApp,
} from '../helpers/app';
import { headers, nextIp, sessionCookie } from '../helpers/flows';

const dbUp = await isPostgresReachable();
const TURNSTILE = '1x00000000000000000000AA';

async function registerUser(t: TestApp, username: string, email: string) {
  const res = await t.app.inject({
    method: 'POST',
    url: '/api/auth/register',
    remoteAddress: nextIp(),
    headers: headers(),
    payload: { username, email, password: 'correct horse battery', turnstileToken: TURNSTILE },
  });
  expect(res.statusCode).toBe(201);
  const [u] = await t.db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.username, username))
    .limit(1);
  const [ue] = await t.db
    .select({ id: userEmails.id })
    .from(userEmails)
    .where(eq(userEmails.userId, u!.id))
    .limit(1);
  return ue!.id;
}

async function issueToken(t: TestApp, userEmailId: string, plaintext: string) {
  await t.db.insert(emailVerificationTokens).values({
    userEmailId,
    tokenHash: hashToken(plaintext),
    expiresAt: new Date(Date.now() + 60 * 60_000),
  });
}

function verify(t: TestApp, token: string, ip = nextIp()) {
  return t.app.inject({
    method: 'POST',
    url: '/api/auth/verify-email',
    remoteAddress: ip,
    headers: headers(),
    payload: { token },
  });
}

describe.skipIf(!dbUp)('email verification conflicts and resends (needs Postgres)', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await closeTestApp(t);
  });
  beforeEach(async () => {
    await resetDatabase(t.db);
  });

  it('returns a clean 409 when another account already verified the address', async () => {
    const shared = 'shared@example.com';
    const emailA = await registerUser(t, 'first_owner', shared);
    const emailB = await registerUser(t, 'second_owner', shared);

    await issueToken(t, emailA, 'token-a');
    await issueToken(t, emailB, 'token-b');

    expect((await verify(t, 'token-a')).statusCode).toBe(200);

    const conflict = await verify(t, 'token-b');
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().error).toBe('email_in_use');

    // The losing token is consumed, so a retry gives the normal invalid-token
    // answer instead of the same conflict forever.
    const retry = await verify(t, 'token-b');
    expect(retry.statusCode).toBe(400);
    expect(retry.json().error).toBe('invalid_token');
  });

  it('logs in unverified, resends once a minute, and refuses once verified', async () => {
    const email = 'resend@example.com';
    const emailId = await registerUser(t, 'resend_user', email);
    // Registration already sent one link; pretend a minute has passed so the
    // first manual resend is allowed.
    await t.db
      .update(emailVerificationTokens)
      .set({ createdAt: new Date(Date.now() - 2 * 60_000) })
      .where(eq(emailVerificationTokens.userEmailId, emailId));

    const login = await t.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      remoteAddress: nextIp(),
      headers: headers(),
      payload: { username: 'resend_user', password: 'correct horse battery', turnstileToken: TURNSTILE },
    });
    expect(login.statusCode, login.body).toBe(200); // login is allowed before verification
    const cookie = sessionCookie(login)!;

    const first = await t.app.inject({
      method: 'POST',
      url: '/api/auth/resend-verification',
      remoteAddress: nextIp(),
      headers: headers(cookie),
      payload: {},
    });
    expect(first.statusCode, first.body).toBe(200);
    expect(t.app.services.email.lastTo(email)?.template).toBe('verification');

    const tooSoon = await t.app.inject({
      method: 'POST',
      url: '/api/auth/resend-verification',
      remoteAddress: nextIp(),
      headers: headers(cookie),
      payload: {},
    });
    expect(tooSoon.statusCode).toBe(429);

    // Verify, then resend has nothing to do.
    await t.db
      .update(userEmails)
      .set({ isVerified: true, verifiedAt: new Date() })
      .where(eq(userEmails.email, email));
    const afterVerify = await t.app.inject({
      method: 'POST',
      url: '/api/auth/resend-verification',
      remoteAddress: nextIp(),
      headers: headers(cookie),
      payload: {},
    });
    expect(afterVerify.statusCode).toBe(400);
    expect(afterVerify.json().error).toBe('already_verified');
  });

  it('resend requires a session', async () => {
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/auth/resend-verification',
      remoteAddress: nextIp(),
      headers: headers(),
      payload: {},
    });
    expect(res.statusCode, res.body).toBe(401);
  });
});

