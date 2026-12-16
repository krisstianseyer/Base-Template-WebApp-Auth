#!/usr/bin/env node
/**
 * Live smoke checks for a deployed Auth Template environment.
 *
 * Unauthenticated by design: it must run from a CI cron with no session, no MFA
 * seed and no write access, so it only proves what an anonymous visitor can
 * observe — the API answers, the database is reachable through it, both SPAs
 * serve their shell, the host separation holds, the archive link works, the
 * Stripe webhook rejects unsigned calls, and the security headers are on.
 *
 *   node scripts/smoke.mjs                     # local: app 16000, admin 16500
 *   SMOKE_APP_URL=https://app.example.com \
 *   SMOKE_ADMIN_URL=https://admin.example.com \
 *   SMOKE_PROD=1 node scripts/smoke.mjs        # deployed: adds host-guard + TLS checks
 *
 * Exits 1 on any failed check, so it can gate a scheduled workflow.
 */

const APP = (process.env.SMOKE_APP_URL ?? 'http://localhost:16000').replace(/\/+$/, '');
const ADMIN = (process.env.SMOKE_ADMIN_URL ?? 'http://localhost:16500').replace(/\/+$/, '');
const PROD = /^(1|true|yes)$/i.test(process.env.SMOKE_PROD ?? '');
const TIMEOUT_MS = 10_000;

const results = [];
let failures = 0;

async function check(name, fn) {
  const started = Date.now();
  try {
    const detail = await fn();
    results.push({ ok: true, name, detail: detail ?? '', ms: Date.now() - started });
  } catch (err) {
    failures += 1;
    results.push({ ok: false, name, detail: err.message, ms: Date.now() - started });
  }
}

function skip(name, reason) {
  results.push({ ok: true, skipped: true, name, detail: reason, ms: 0 });
}

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

async function fetchRaw(url, init = {}) {
  const res = await fetch(url, {
    redirect: 'manual',
    signal: AbortSignal.timeout(TIMEOUT_MS),
    ...init,
  });
  return res;
}

async function getJson(url) {
  const res = await fetchRaw(url, { headers: { accept: 'application/json' } });
  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(`${url} returned non-JSON (${res.status}): ${text.slice(0, 120)}`);
  }
  return { res, body };
}

async function getHtml(url) {
  const res = await fetchRaw(url);
  const text = await res.text();
  return { res, text };
}

const header = (res, name) => res.headers.get(name) ?? '';

async function main() {
  console.log(`smoke: app=${APP} admin=${ADMIN} mode=${PROD ? 'production' : 'local'}`);

  let maintenance = false;
  await check('app /api/status answers 200 with {maintenance,message}', async () => {
    const { res, body } = await getJson(`${APP}/api/status`);
    assert(res.status === 200, `expected 200, got ${res.status}`);
    assert(typeof body.maintenance === 'boolean', 'maintenance is not a boolean');
    assert(typeof body.message === 'string', 'message is not a string');
    maintenance = body.maintenance;
    return maintenance ? 'maintenance mode is ON' : 'maintenance off';
  });

  await check('app /api/status carries helmet headers', async () => {
    const { res } = await getJson(`${APP}/api/status`);
    const csp = header(res, 'content-security-policy');
    assert(header(res, 'x-content-type-options') === 'nosniff', 'x-content-type-options missing');
    assert(header(res, 'x-frame-options') === 'DENY', 'x-frame-options is not DENY');
    assert(header(res, 'referrer-policy') === 'no-referrer', 'referrer-policy is not no-referrer');
    assert(csp.includes("default-src 'none'"), `CSP is not locked down: "${csp}"`);
    assert(header(res, 'permissions-policy').includes('camera=()'), 'permissions-policy missing');
    return 'nosniff, DENY, no-referrer, CSP default-src none';
  });

  await check('public SPA serves its shell', async () => {
    const { res, text } = await getHtml(`${APP}/`);
    assert(res.status === 200, `expected 200, got ${res.status}`);
    assert(/text\/html/.test(header(res, 'content-type')), 'not served as text/html');
    assert(text.includes('id="app"'), 'no #app mount point in the shell');
    return `${text.length} bytes`;
  });

  await check('public SPA deep link /signin is reachable (catch-all document)', async () => {
    const { res, text } = await getHtml(`${APP}/signin`);
    assert(res.status === 200, `expected 200 for /signin, got ${res.status}`);
    assert(text.includes('id="app"'), '/signin did not return the SPA shell');
    return 'history-mode routing ok';
  });

  await check('admin SPA serves its shell', async () => {
    const { res, text } = await getHtml(`${ADMIN}/`);
    assert(res.status === 200, `expected 200, got ${res.status}`);
    assert(text.includes('id="app"'), 'no #app mount point in the admin shell');
    return `${text.length} bytes`;
  });

  await check('admin API answers on the admin host', async () => {
    const { res, body } = await getJson(`${ADMIN}/admin/api/health`);
    assert(res.status === 200, `expected 200, got ${res.status}`);
    assert(body.status === 'ok' && body.scope === 'admin', `unexpected body: ${JSON.stringify(body)}`);
    return 'admin namespace routed';
  });

  await check('referral link sets the ref cookie and redirects to /signup', async () => {
    const res = await fetchRaw(`${APP}/r/SMOKE-UNKNOWN-CODE`);
    assert([302, 303, 307].includes(res.status), `expected a redirect, got ${res.status}`);
    const location = header(res, 'location');
    assert(/\/signup$/.test(location), `redirect target is "${location}"`);
    const cookies = res.headers.getSetCookie?.() ?? [];
    assert(cookies.some((c) => /^ref=/.test(c)), 'no ref cookie in Set-Cookie');
    assert(cookies.some((c) => /ref=.*HttpOnly/i.test(c)), 'ref cookie is not HttpOnly');
    return location;
  });

  await check('Stripe webhook rejects an unsigned POST', async () => {
    const res = await fetchRaw(`${APP}/api/billing/webhook`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    assert(res.status === 400, `expected 400 for an unsigned webhook, got ${res.status}`);
    return 'signature required';
  });

  if (PROD) {
    await check('admin host refuses the public API namespace', async () => {
      const res = await fetchRaw(`${ADMIN}/api/status`);
      assert(res.status === 404, `expected 404 from host-guard, got ${res.status}`);
      return 'cross-host /api blocked';
    });

    await check('app host refuses the admin API namespace', async () => {
      const res = await fetchRaw(`${APP}/admin/api/health`);
      assert(res.status === 404, `expected 404 from host-guard, got ${res.status}`);
      return 'cross-host /admin/api blocked';
    });

    await check('plain http redirects to https', async () => {
      const app = new URL(APP);
      assert(app.protocol === 'https:', 'SMOKE_APP_URL must be https in production mode');
      const res = await fetchRaw(`http://${app.host}/api/status`);
      assert([301, 302, 307, 308].includes(res.status), `expected a redirect, got ${res.status}`);
      const location = header(res, 'location');
      assert(location.startsWith('https://'), `redirect target "${location}" is not https`);
      return `${res.status} -> ${location}`;
    });
  } else {
    skip('host-guard cross-host checks', 'requires NODE_ENV=production (set SMOKE_PROD=1)');
    skip('http -> https redirect', 'local URLs are plain http');
  }

  const pad = Math.max(...results.map((r) => r.name.length));
  for (const r of results) {
    const status = r.skipped ? 'SKIP' : r.ok ? 'PASS' : 'FAIL';
    console.log(`${status}  ${r.name.padEnd(pad)}  ${r.detail}${r.ok ? '' : '  <<<'}`);
  }
  const ran = results.filter((r) => !r.skipped).length;
  const passed = results.filter((r) => !r.skipped && r.ok).length;
  console.log(
    `\n${passed}/${ran} checks passed` +
      (maintenance ? ' — maintenance mode is enabled, public routes return 503' : '')
  );
  if (failures > 0) {
    console.error(`smoke: ${failures} failed`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(`smoke: fatal: ${err.message}`);
  process.exit(1);
});
