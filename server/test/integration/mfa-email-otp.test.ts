import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as OTPAuth from 'otpauth';
import { eq } from 'drizzle-orm';
import { userEmails } from '../../src/db/schema/index';
import { emailOtpCodes } from '../../src/db/schema/index';
import { hashToken } from '../../src/lib/crypto';
import { createTestApp, resetDatabase, closeTestApp, isPostgresReachable, type TestApp } from '../helpers/app';
import { headers, registerVerifyLogin, pendingCookie, type RegisteredUser } from '../helpers/flows';

const dbUp = await isPostgresReachable();
const TURNSTILE = '1x00000000000000000000AA';

describe.skipIf(!dbUp)('email OTP factor rules (needs Postgres: docker compose up -d)', () => {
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

  async function loginToPending(user: RegisteredUser): Promise<string> {
    const login = await t.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: headers(),
      payload: { username: user.username, password: user.password, turnstileToken: TURNSTILE },
    });
    expect(login.statusCode).toBe(200);
    expect(login.json().mfaRequired).toBe(true);
    const pending = pendingCookie(login);
    expect(pending).toBeDefined();
    return pending!;
  }

  it('refuses email OTP at login for a user who enrolled only TOTP', async () => {
    const user = await registerVerifyLogin(t);

    const begin = await t.app.inject({
      method: 'POST',
      url: '/api/account/mfa/totp/begin',
      headers: headers(user.cookie),
      payload: { password: user.password },
    });
    expect(begin.statusCode).toBe(200);
    const totp = new OTPAuth.TOTP({
      secret: OTPAuth.Secret.fromBase32(begin.json().secret as string),
      digits: 6,
      period: 30,
    });
    const confirm = await t.app.inject({
      method: 'POST',
      url: '/api/account/mfa/totp/confirm',
      headers: headers(user.cookie),
      payload: { code: totp.generate(), password: user.password },
    });
    expect(confirm.statusCode).toBe(200);

    const pending = await loginToPending(user);

    // The mailbox must not become an implicit second factor.
    const send = await t.app.inject({
      method: 'POST',
      url: '/api/auth/mfa/email-otp/send',
      headers: headers(pending),
      payload: {},
    });
    expect(send.statusCode).toBe(400);
    expect(send.json().error).toBe('not_enrolled');

    const verify = await t.app.inject({
      method: 'POST',
      url: '/api/auth/mfa/verify',
      headers: headers(pending),
      payload: { method: 'email_otp', code: '12345678' },
    });
    expect(verify.statusCode).toBe(400);
    expect(verify.json().error).toBe('not_enrolled');
  });

  it('verifies the newest code even when an older unconsumed code has expired', async () => {
    const user = await registerVerifyLogin(t);

    const enable = await t.app.inject({
      method: 'POST',
      url: '/api/account/mfa/email-otp/enable',
      headers: headers(user.cookie),
      payload: { password: user.password },
    });
    expect(enable.statusCode).toBe(200);

    const pending = await loginToPending(user);

    const [ue] = await t.db
      .select({ id: userEmails.id })
      .from(userEmails)
      .where(eq(userEmails.email, user.email))
      .limit(1);

    // Stale, expired, unconsumed code from an earlier attempt...
    const tenMinAgo = new Date(Date.now() - 10 * 60_000);
    await t.db.insert(emailOtpCodes).values({
      userId: user.userId,
      sentToEmailId: ue!.id,
      codeHash: hashToken('00000001'),
      purpose: 'login',
      expiresAt: new Date(Date.now() - 60_000),
      createdAt: tenMinAgo,
      lastSentAt: tenMinAgo,
    });
    // ...must not shadow the freshly issued one.
    await t.db.insert(emailOtpCodes).values({
      userId: user.userId,
      sentToEmailId: ue!.id,
      codeHash: hashToken('87654321'),
      purpose: 'login',
      expiresAt: new Date(Date.now() + 10 * 60_000),
    });

    const verify = await t.app.inject({
      method: 'POST',
      url: '/api/auth/mfa/verify',
      headers: headers(pending),
      payload: { method: 'email_otp', code: '87654321' },
    });
    expect(verify.statusCode).toBe(200);
    expect(verify.json().user).toBeDefined();
  });
});
