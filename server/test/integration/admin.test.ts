import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Stripe } from '../../src/lib/stripe';
import { users } from '../../src/db/schema/index';
import {
  createTestApp,
  resetDatabase,
  closeTestApp,
  isPostgresReachable,
  type TestApp,
} from '../helpers/app';
import { nextIp, registerVerifyLogin } from '../helpers/flows';
import { bootstrapAdmin } from '../../src/cli/bootstrap-admin';

const dbUp = await isPostgresReachable();
const ADMIN_ORIGIN = 'http://localhost:5174';

function fakeStripe(): Stripe {
  return {
    customers: { create: async () => ({ id: 'cus_x' }) },
  } as unknown as Stripe;
}

/** Admin-host JSON request helper (CSRF origin = ADMIN_URL). */
function adminReq(t: TestApp, method: 'GET' | 'POST', url: string, cookie?: string, payload?: object) {
  const headers: Record<string, string> = {
    origin: ADMIN_ORIGIN,
    'content-type': 'application/json',
  };
  if (cookie) headers.cookie = cookie;
  return t.app.inject({ method, url: `/admin/api${url}`, remoteAddress: nextIp(), headers, payload: payload ?? (method === 'POST' ? {} : undefined) });
}

describe.skipIf(!dbUp)('admin isolation + forced onboarding (needs Postgres)', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp({ stripe: fakeStripe() });
  });
  afterAll(async () => {
    await closeTestApp(t);
  });
  beforeEach(async () => {
    await resetDatabase(t.db);
  });

  it('rejects unauthenticated admin management routes', async () => {
    const res = await adminReq(t, 'GET', '/users');
    expect(res.statusCode).toBe(401);
  });

  it('bootstrap-admin is one-time only', async () => {
    const first = await bootstrapAdmin(t.db, t.app.config, t.app.services);
    expect(first.oneTimePassword.length).toBeGreaterThan(20);
    await expect(bootstrapAdmin(t.db, t.app.config, t.app.services)).rejects.toThrow(/one-time/);
  });

  it('a bootstrapped admin must change password, then enroll MFA before routes resolve', async () => {
    const { oneTimePassword } = await bootstrapAdmin(t.db, t.app.config, t.app.services);
    const username = t.app.config.ADMIN_USERNAME;

    const login = await adminReq(t, 'POST', '/auth/login', undefined, {
      username,
      password: oneTimePassword,
    });
    expect(login.statusCode).toBe(200);
    expect(login.json().mustEnrollMfa).toBe(true);
    const cookie = `admin_session=${login.cookies.find((c) => c.name === 'admin_session')!.value}`;

    // Forced password change still pending -> management route blocked.
    const blocked = await adminReq(t, 'GET', '/users', cookie);
    expect(blocked.statusCode).toBe(403);

    // Change password.
    const changed = await adminReq(t, 'POST', '/auth/change-password', cookie, {
      currentPassword: oneTimePassword,
      newPassword: 'a-brand-new-strong-passphrase',
    });
    expect(changed.statusCode).toBe(200);

    // Still no MFA -> still blocked from management, but enrollment is reachable.
    const stillBlocked = await adminReq(t, 'GET', '/users', cookie);
    expect(stillBlocked.statusCode).toBe(403);
    const begin = await adminReq(t, 'POST', '/auth/mfa/totp/begin', cookie);
    expect(begin.statusCode).toBe(200);
    expect(begin.json().secret).toBeTruthy();
  });

  it('a regular user cannot authenticate on the admin host', async () => {
    const u = await registerVerifyLogin(t);
    const res = await adminReq(t, 'POST', '/auth/login', undefined, {
      username: u.username,
      password: u.password,
    });
    // Password is valid but role != admin -> generic 401.
    expect(res.statusCode).toBe(401);
  });

  it('CLI resolveActor rejects a non-admin username', async () => {
    const u = await registerVerifyLogin(t);
    await expect(t.app.services.admin.resolveActor(u.username)).rejects.toThrow();
    // And accepts a real admin.
    await bootstrapAdmin(t.db, t.app.config, t.app.services);
    const [admin] = await t.db.select().from(users).where(eq(users.role, 'admin')).limit(1);
    const actor = await t.app.services.admin.resolveActor(admin!.username);
    expect(actor.userId).toBe(admin!.id);
  });
});
