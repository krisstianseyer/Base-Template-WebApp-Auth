import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createTestApp,
  resetDatabase,
  closeTestApp,
  isPostgresReachable,
  type TestApp,
} from '../helpers/app';
import { headers, registerVerifyLogin } from '../helpers/flows';

const dbUp = await isPostgresReachable();

/**
 * When an account has no MFA enrolled, `requireStepUp` falls back to password
 * re-entry. That path now feeds a dedicated step-up counter rather than login's,
 * so a stolen session cookie can't lock the owner out of password login while
 * still being unable to grind guesses for free. Five failures put step-up on a
 * cooldown; these tests hold that in place.
 */
describe.skipIf(!dbUp)('step-up password lockout (needs Postgres)', () => {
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

  // No per-route rate limit on this one, so it is exactly the budget an
  // attacker would pick: the guard itself has to do the throttling.
  const stepUp = (cookie: string, password: string) => ({
    method: 'POST' as const,
    url: '/api/account/mfa/totp/begin',
    headers: headers(cookie),
    payload: { password },
  });

  it('locks the account after repeated wrong step-up passwords', async () => {
    const u = await registerVerifyLogin(t);

    // Default `lockout_threshold` is 5.
    for (let i = 0; i < 5; i += 1) {
      const res = await t.app.inject(stepUp(u.cookie, `wrong-guess-${i}`));
      expect(res.statusCode).toBe(403);
    }

    // The real password must now be refused too — proving the failures were
    // counted rather than merely rejected one at a time. Step-up has its own
    // lockout, so the refusal is 429 (not 403 like a wrong password).
    const locked = await t.app.inject(stepUp(u.cookie, u.password));
    expect(locked.statusCode).toBe(429);
  });

  it('accepts the correct password when the account is not locked', async () => {
    // Discriminator for the test above: the final 403 there must come from the
    // lockout, not from this route refusing every password.
    const u = await registerVerifyLogin(t);
    const res = await t.app.inject(stepUp(u.cookie, u.password));
    expect(res.statusCode).toBe(200);
  });
});
