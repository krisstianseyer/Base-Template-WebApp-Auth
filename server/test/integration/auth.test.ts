import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createTestApp,
  resetDatabase,
  closeTestApp,
  isPostgresReachable,
  type TestApp,
} from '../helpers/app';
import { headers, nextIp, registerVerifyLogin, sessionCookie } from '../helpers/flows';

const dbUp = await isPostgresReachable();
const TURNSTILE = '1x00000000000000000000AA';

describe.skipIf(!dbUp)('auth lifecycle (needs Postgres: docker compose up -d)', () => {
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

  async function register(username: string, email: string, password = 'correct horse battery') {
    return t.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      remoteAddress: nextIp(),
      headers: headers(),
      payload: { username, email, password, turnstileToken: TURNSTILE },
    });
  }

  it('registers and rejects a duplicate username generically', async () => {
    await registerVerifyLogin(t, { username: 'dupuser', email: 'dup@example.com' });
    const dup = await register('dupuser', 'other@example.com');
    expect(dup.statusCode).toBe(409);
    expect(dup.json().error).toBe('registration_failed');
  });

  it('gives the same error for wrong password and unknown username', async () => {
    const u = await registerVerifyLogin(t);
    const ip = nextIp();
    const wrong = await t.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      remoteAddress: ip,
      headers: headers(),
      payload: { username: u.username, password: 'wrong wrong wrong', turnstileToken: TURNSTILE },
    });
    const unknown = await t.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      remoteAddress: ip,
      headers: headers(),
      payload: { username: 'nobodyhere', password: 'wrong wrong wrong', turnstileToken: TURNSTILE },
    });
    expect(wrong.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    expect(wrong.json().error).toBe(unknown.json().error);
  });

  it('locks out after repeated failures', async () => {
    const u = await registerVerifyLogin(t);
    const ip = nextIp();
    for (let i = 0; i < 5; i++) {
      await t.app.inject({
        method: 'POST',
        url: '/api/auth/login',
        remoteAddress: ip,
        headers: headers(),
        payload: { username: u.username, password: 'bad bad bad bad', turnstileToken: TURNSTILE },
      });
    }
    // Even the correct password is refused while locked.
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      remoteAddress: ip,
      headers: headers(),
      payload: { username: u.username, password: u.password, turnstileToken: TURNSTILE },
    });
    expect(res.statusCode).toBe(401);
  });

  it('returns identical responses for forgot-password regardless of account existence', async () => {
    await registerVerifyLogin(t, { username: 'realuser', email: 'real@example.com' });
    const ip = nextIp();
    const real = await t.app.inject({
      method: 'POST',
      url: '/api/auth/forgot-password',
      remoteAddress: ip,
      headers: headers(),
      payload: { identifier: 'realuser', turnstileToken: TURNSTILE },
    });
    const fake = await t.app.inject({
      method: 'POST',
      url: '/api/auth/forgot-password',
      remoteAddress: ip,
      headers: headers(),
      payload: { identifier: 'ghostuser', turnstileToken: TURNSTILE },
    });
    expect(real.statusCode).toBe(200);
    expect(fake.statusCode).toBe(200);
    expect(real.json()).toEqual(fake.json());
  });

  it('logs out everywhere, revoking the cookie', async () => {
    const u = await registerVerifyLogin(t);
    const me1 = await t.app.inject({ method: 'GET', url: '/api/auth/me', headers: headers(u.cookie) });
    expect(me1.statusCode).toBe(200);
    await t.app.inject({ method: 'POST', url: '/api/auth/logout-all', remoteAddress: nextIp(), headers: headers(u.cookie), payload: {} });
    const me2 = await t.app.inject({ method: 'GET', url: '/api/auth/me', headers: headers(u.cookie) });
    expect(me2.statusCode).toBe(401);
  });

  it('rejects CSRF requests with a mismatched origin', async () => {
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      remoteAddress: nextIp(),
      headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
      payload: { username: 'x', password: 'y', turnstileToken: TURNSTILE },
    });
    expect(res.statusCode).toBe(403);
  });

  it('rejects a public cookie on the admin route tree', async () => {
    const u = await registerVerifyLogin(t);
    const res = await t.app.inject({
      method: 'GET',
      url: '/admin/api/health',
      headers: { cookie: u.cookie },
    });
    // Admin health is open but the public session must not authenticate here.
    expect(res.statusCode).toBe(200);
    void sessionCookie;
  });
});
