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
 * The WebAuthn *registration* challenge round-trips through a signed cookie
 * rather than server state. Signing the challenge alone would make that cookie a
 * bearer credential: anyone with an account can mint one from their own
 * `/options` call, then replay it on a stolen session to enroll their own
 * authenticator on someone else's account — which mints the step-up that gates
 * every other identity mutation. The payload is bound to a user and an issue
 * time; these tests hold that binding in place.
 */
describe.skipIf(!dbUp)('webauthn registration challenge binding (needs Postgres)', () => {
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

  async function beginRegistration(cookie: string, password: string) {
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/account/mfa/webauthn/options',
      headers: headers(cookie),
      payload: { password },
    });
    expect(res.statusCode).toBe(200);
    const reg = res.cookies.find((c) => c.name === 'webauthn_reg');
    expect(reg).toBeDefined();
    return `webauthn_reg=${reg!.value}`;
  }

  it("rejects another user's registration challenge cookie", async () => {
    const victim = await registerVerifyLogin(t);
    const attacker = await registerVerifyLogin(t);

    // Attacker mints a perfectly-signed challenge cookie on their own account.
    const stolenChallenge = await beginRegistration(attacker.cookie, attacker.password);

    // ...then replays it against the victim's session.
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/account/mfa/webauthn/verify',
      headers: headers(`${victim.cookie}; ${stolenChallenge}`),
      payload: { response: {} },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('no_challenge');
  });

  it('accepts its own challenge cookie far enough to reach verification', async () => {
    // Discriminator for the test above: the rejection there must come from the
    // user binding, not from the endpoint refusing every cookie. On the session
    // it was issued to, the same cookie gets past the challenge check and fails
    // later, on the (empty) authenticator response.
    const u = await registerVerifyLogin(t);
    const challenge = await beginRegistration(u.cookie, u.password);

    const res = await t.app.inject({
      method: 'POST',
      url: '/api/account/mfa/webauthn/verify',
      headers: headers(`${u.cookie}; ${challenge}`),
      payload: { response: {} },
    });

    expect(res.json().error).not.toBe('no_challenge');
  });
});
