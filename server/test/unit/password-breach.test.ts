import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { isPasswordBreached } from '../../src/lib/password-breach';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('isPasswordBreached', () => {
  it('reports a breach when the suffix is present in the range response', async () => {
    const password = 'password123';
    const sha1 = createHash('sha1').update(password).digest('hex').toUpperCase();
    const suffix = sha1.slice(5);
    const body = `${suffix}:42\nAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA:1`;
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, text: async () => body }));

    const result = await isPasswordBreached(password);
    expect(result).toEqual({ breached: true, count: 42 });
  });

  it('reports no breach when the suffix is absent', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, text: async () => 'AAAA:1\nBBBB:2' }));

    const result = await isPasswordBreached('some-unique-password');
    expect(result).toEqual({ breached: false, count: 0 });
  });

  it('fails open on network error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')));

    const result = await isPasswordBreached('anything');
    expect(result).toEqual({ breached: false, count: 0 });
  });

  it('fails open on a timeout (abort)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(() => {
        const err = new Error('aborted');
        err.name = 'AbortError';
        return Promise.reject(err);
      })
    );

    const result = await isPasswordBreached('anything');
    expect(result).toEqual({ breached: false, count: 0 });
  });

  it('fails open on a non-ok response', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, text: async () => '' }));

    const result = await isPasswordBreached('anything');
    expect(result).toEqual({ breached: false, count: 0 });
  });
});
