import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { userEmails } from '../../src/db/schema/index';
import {
  createTestApp,
  resetDatabase,
  closeTestApp,
  isPostgresReachable,
  type TestApp,
} from '../helpers/app';
import { headers, registerVerifyLogin } from '../helpers/flows';

const dbUp = await isPostgresReachable();

describe.skipIf(!dbUp)('account settings (needs Postgres: docker compose up -d)', () => {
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

  it('adds, lists, and blocks removal of the primary email', async () => {
    const u = await registerVerifyLogin(t);
    const add = await t.app.inject({
      method: 'POST',
      url: '/api/account/emails',
      headers: headers(u.cookie),
      payload: { email: 'backup@example.com', password: u.password },
    });
    expect(add.statusCode).toBe(201);

    const list = await t.app.inject({ method: 'GET', url: '/api/account/emails', headers: headers(u.cookie) });
    expect(list.statusCode).toBe(200);
    const emails = list.json().emails as { id: string; isPrimary: boolean }[];
    expect(emails).toHaveLength(2);
    const primary = emails.find((e) => e.isPrimary)!;

    const del = await t.app.inject({
      method: 'DELETE',
      url: `/api/account/emails/${primary.id}`,
      headers: headers(u.cookie),
      payload: { password: u.password },
    });
    expect(del.statusCode).toBe(400);
  });

  it('rejects adding an email verified on another account (generic)', async () => {
    const a = await registerVerifyLogin(t);
    const b = await registerVerifyLogin(t);
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/account/emails',
      headers: headers(b.cookie),
      payload: { email: a.email, password: b.password },
    });
    expect(res.statusCode).toBe(409);
  });

  // A stolen session cookie must not be able to attach an attacker-controlled
  // address: a backup email is a password-reset destination, so adding one is an
  // account-takeover step and needs the factor proven, like every other
  // identity mutation.
  it('refuses to add an email without step-up', async () => {
    const u = await registerVerifyLogin(t);
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/account/emails',
      headers: headers(u.cookie),
      payload: { email: 'nostepup@example.com' },
    });
    expect(res.statusCode).toBe(403);
  });

  it('enforces the username-change cooldown', async () => {
    const u = await registerVerifyLogin(t);
    const first = await t.app.inject({
      method: 'POST',
      url: '/api/account/username',
      headers: headers(u.cookie),
      payload: { username: `${u.username}x`, password: u.password },
    });
    expect(first.statusCode).toBe(200);
    const second = await t.app.inject({
      method: 'POST',
      url: '/api/account/username',
      headers: headers(u.cookie),
      payload: { username: `${u.username}y`, password: u.password },
    });
    expect(second.statusCode).toBe(400);
    expect(second.json().error).toBe('username_cooldown');
  });

  it('changes password with the current one and rejects a wrong one', async () => {
    const u = await registerVerifyLogin(t);
    const wrong = await t.app.inject({
      method: 'POST',
      url: '/api/account/password',
      headers: headers(u.cookie),
      payload: { currentPassword: 'nope nope nope', newPassword: 'a brand new secret' },
    });
    expect(wrong.statusCode).toBe(400);
    const ok = await t.app.inject({
      method: 'POST',
      url: '/api/account/password',
      headers: headers(u.cookie),
      payload: { currentPassword: u.password, newPassword: 'a brand new secret' },
    });
    expect(ok.statusCode).toBe(200);
  });

  it('revokes the old session and issues a fresh one on password change', async () => {
    const u = await registerVerifyLogin(t);
    const changed = await t.app.inject({
      method: 'POST',
      url: '/api/account/password',
      headers: headers(u.cookie),
      payload: { currentPassword: u.password, newPassword: 'a brand new secret' },
    });
    expect(changed.statusCode).toBe(200);
    const newCookie = changed.cookies.find((c) => c.name === 'session');
    expect(newCookie).toBeDefined();
    expect(newCookie!.value).not.toBe(u.cookie.replace('session=', ''));

    const withOldCookie = await t.app.inject({
      method: 'GET',
      url: '/api/account/mfa',
      headers: headers(u.cookie),
    });
    expect(withOldCookie.statusCode).toBe(401);

    const withNewCookie = await t.app.inject({
      method: 'GET',
      url: '/api/account/mfa',
      headers: headers(`session=${newCookie!.value}`),
    });
    expect(withNewCookie.statusCode).toBe(200);
  });

  it('anonymizes on self-deletion while keeping the row', async () => {
    const u = await registerVerifyLogin(t);
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/account/delete',
      headers: headers(u.cookie),
      payload: { password: u.password, confirm: true },
    });
    expect(res.statusCode).toBe(200);
    const emails = await t.db.select().from(userEmails).where(eq(userEmails.userId, u.userId));
    expect(emails).toHaveLength(0);
    // Login now impossible.
    const login = await t.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: headers(),
      payload: { username: u.username, password: u.password, turnstileToken: '1x00000000000000000000AA' },
    });
    expect(login.statusCode).toBe(401);
  });

  it('rejects unauthenticated access', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/api/account/emails', headers: headers() });
    expect(res.statusCode).toBe(401);
  });

  it('rejects a non-uuid :id with 400 rather than letting Postgres raise a 500', async () => {
    const u = await registerVerifyLogin(t);
    for (const url of [
      '/api/account/sessions/not-a-uuid',
      '/api/account/emails/not-a-uuid',
      '/api/account/mfa/webauthn/not-a-uuid',
    ]) {
      const res = await t.app.inject({
        method: 'DELETE',
        url,
        headers: headers(u.cookie),
        payload: { password: u.password },
      });
      expect(res.statusCode, url).toBe(400);
      expect(res.json().error, url).toBe('validation_error');
    }
  });
});
