import { createHash } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';

/** Checks a password against the HIBP k-anonymity range API. Fails open (allows) on any network error. */
export async function isPasswordBreached(
  password: string,
  log?: FastifyBaseLogger
): Promise<{ breached: boolean; count: number }> {
  const sha1 = createHash('sha1').update(password).digest('hex').toUpperCase();
  const prefix = sha1.slice(0, 5);
  const suffix = sha1.slice(5);
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3000);
    const res = await fetch(`https://api.pwnedpasswords.com/range/${prefix}`, {
      signal: controller.signal,
      headers: { 'Add-Padding': 'true' },
    });
    clearTimeout(timeout);
    if (!res.ok) return { breached: false, count: 0 };
    const body = await res.text();
    for (const line of body.split('\n')) {
      const [suf, count] = line.trim().split(':');
      if (suf === suffix) return { breached: true, count: Number(count) || 0 };
    }
    return { breached: false, count: 0 };
  } catch (err) {
    log?.warn({ err }, 'HIBP breach check failed; failing open');
    return { breached: false, count: 0 };
  }
}
