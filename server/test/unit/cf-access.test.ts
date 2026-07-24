import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createSign, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { verifyCfAccessJwt, resetCfAccessCache } from '../../src/lib/cf-access';

const TEAM_DOMAIN = 'acme.cloudflareaccess.com';
const AUD = 'aud-tag-123';
const KID = 'test-kid';

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });

function b64url(input: object | string): string {
  return Buffer.from(typeof input === 'string' ? input : JSON.stringify(input)).toString(
    'base64url'
  );
}

function sign(
  payload: Record<string, unknown>,
  opts: { kid?: string; alg?: string; key?: KeyObject } = {}
): string {
  const header = b64url({ alg: opts.alg ?? 'RS256', kid: opts.kid ?? KID });
  const body = b64url(payload);
  const signer = createSign('RSA-SHA256');
  signer.update(`${header}.${body}`);
  const sig = signer.sign(opts.key ?? privateKey).toString('base64url');
  return `${header}.${body}.${sig}`;
}

function validPayload(overrides: Record<string, unknown> = {}) {
  const now = Math.floor(Date.now() / 1000);
  return {
    aud: [AUD],
    iss: `https://${TEAM_DOMAIN}`,
    exp: now + 600,
    iat: now,
    sub: 'user-1',
    email: 'admin@example.com',
    ...overrides,
  };
}

const jwks = () => ({
  keys: [{ ...publicKey.export({ format: 'jwk' }), kid: KID, alg: 'RS256' }],
});

describe('verifyCfAccessJwt', () => {
  beforeEach(() => {
    resetCfAccessCache();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, json: async () => jwks() }) as unknown as Response)
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const opts = { teamDomain: TEAM_DOMAIN, aud: AUD };

  it('accepts a correctly signed token and returns the identity', async () => {
    const identity = await verifyCfAccessJwt(sign(validPayload()), opts);
    expect(identity).toEqual({ sub: 'user-1', email: 'admin@example.com' });
  });

  it('rejects a token signed by a different key', async () => {
    const attacker = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const token = sign(validPayload(), { key: attacker.privateKey });
    await expect(verifyCfAccessJwt(token, opts)).rejects.toThrow(/bad signature/);
  });

  it('rejects a token for another Access application', async () => {
    const token = sign(validPayload({ aud: ['some-other-app'] }));
    await expect(verifyCfAccessJwt(token, opts)).rejects.toThrow(/audience mismatch/);
  });

  it('rejects a token from another team', async () => {
    const token = sign(validPayload({ iss: 'https://evil.cloudflareaccess.com' }));
    await expect(verifyCfAccessJwt(token, opts)).rejects.toThrow(/issuer mismatch/);
  });

  it('rejects an expired token', async () => {
    const token = sign(validPayload({ exp: Math.floor(Date.now() / 1000) - 1 }));
    await expect(verifyCfAccessJwt(token, opts)).rejects.toThrow(/expired/);
  });

  it('rejects alg=none, so an unsigned token cannot pass', async () => {
    const header = b64url({ alg: 'none', kid: KID });
    const body = b64url(validPayload());
    await expect(verifyCfAccessJwt(`${header}.${body}.`, opts)).rejects.toThrow(/unexpected alg/);
  });

  it('fails closed when the JWKS endpoint is unreachable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('network down');
      })
    );
    await expect(verifyCfAccessJwt(sign(validPayload()), opts)).rejects.toThrow();
  });

  it('rejects malformed tokens', async () => {
    await expect(verifyCfAccessJwt('not-a-jwt', opts)).rejects.toThrow(/malformed/);
  });
});
