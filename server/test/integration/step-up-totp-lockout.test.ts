import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as OTPAuth from 'otpauth';
import { eq } from 'drizzle-orm';
import { users } from '../../src/db/schema/index';
import {
  createTestApp,
  resetDatabase,
  closeTestApp,
  isPostgresReachable,
  type TestApp,
} from '../helpers/app';
import { headers, nextIp, registerVerifyLogin } from '../helpers/flows';

const dbUp = await isPostgresReachable();

function stepUp(t: TestApp, cookie: string, code: string) {
  return t.app.inject({
    method: 'POST',
    url: '/api/account/step-up',
    remoteAddress: nextIp(),
    headers: headers(cookie),
    payload: { method: 'totp', code },
  });
}

describe.skipIf(!dbUp)('step-up TOTP lockout (needs Postgres)', () => {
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

  it('locks step-up after repeated wrong TOTP codes, then accepts the right one once cleared', async () => {
    const u = await registerVerifyLogin(t);

    // Enrol TOTP; still no MFA on the session, so step-up uses the password fallback.
    const begin = await t.app.inject({
      method: 'POST',
      url: '/api/account/mfa/totp/begin',
      remoteAddress: nextIp(),
      headers: headers(u.cookie),
      payload: { password: u.password },
    });
    expect(begin.statusCode).toBe(200);
    const secret = begin.json().secret as string;
    const totp = new OTPAuth.TOTP({
      secret: OTPAuth.Secret.fromBase32(secret),
      digits: 6,
      period: 30,
    });
    const confirm = await t.app.inject({
      method: 'POST',
      url: '/api/account/mfa/totp/confirm',
      remoteAddress: nextIp(),
      headers: headers(u.cookie),
      payload: { code: totp.generate(), password: u.password },
    });
    expect(confirm.statusCode).toBe(200);

    // Five wrong guesses exhaust the dedicated step-up budget.
    for (let i = 0; i < 5; i += 1) {
      const res = await stepUp(t, u.cookie, '000000');
      expect(res.statusCode).toBe(400);
    }

    const locked = await stepUp(t, u.cookie, totp.generate());
    expect(locked.statusCode).toBe(429);
    expect(locked.json().error).toBe('step_up_locked');

    // Prove the lock, not the TOTP path, is what rejected the code: clearing the
    // cooldown lets the next valid code through.
    await t.db
      .update(users)
      .set({ stepUpLockedUntil: null, stepUpFailedCount: 0 })
      .where(eq(users.id, u.userId));
    const unlocked = await stepUp(t, u.cookie, totp.generate());
    expect(unlocked.statusCode).toBe(200);
  });
});
