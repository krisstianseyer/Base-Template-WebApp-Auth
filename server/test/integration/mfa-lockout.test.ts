import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as OTPAuth from 'otpauth';
import { createTestApp, resetDatabase, closeTestApp, isPostgresReachable, type TestApp } from '../helpers/app';
import { headers, registerVerifyLogin, pendingCookie } from '../helpers/flows';

const dbUp = await isPostgresReachable();
const TURNSTILE = '1x00000000000000000000AA';

describe.skipIf(!dbUp)('MFA pending-challenge lockout (needs Postgres: docker compose up -d)', () => {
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

  it('locks the pending challenge after repeated wrong TOTP codes, even for the correct code', async () => {
    const user = await registerVerifyLogin(t);

    const begin = await t.app.inject({
      method: 'POST',
      url: '/api/account/mfa/totp/begin',
      headers: headers(user.cookie),
      payload: { password: user.password },
    });
    expect(begin.statusCode).toBe(200);
    const secret = begin.json().secret as string;
    const totp = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret), digits: 6, period: 30 });

    const confirm = await t.app.inject({
      method: 'POST',
      url: '/api/account/mfa/totp/confirm',
      headers: headers(user.cookie),
      payload: { code: totp.generate(), password: user.password },
    });
    expect(confirm.statusCode).toBe(200);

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

    for (let i = 0; i < 5; i += 1) {
      const res = await t.app.inject({
        method: 'POST',
        url: '/api/auth/mfa/verify',
        headers: headers(pending),
        payload: { method: 'totp', code: '000000' },
      });
      expect(res.statusCode).toBe(400);
    }

    const lockedOut = await t.app.inject({
      method: 'POST',
      url: '/api/auth/mfa/verify',
      headers: headers(pending),
      payload: { method: 'totp', code: totp.generate() },
    });
    expect(lockedOut.statusCode).toBe(401);
  });
});
