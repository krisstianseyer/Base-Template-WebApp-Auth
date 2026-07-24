import { createPublicKey, verify as cryptoVerify, type JsonWebKey } from 'node:crypto';

/**
 * Verifies Cloudflare Access application tokens (the `Cf-Access-Jwt-Assertion`
 * header).
 *
 * Header presence alone proves nothing — anyone who can reach the origin
 * directly, bypassing Cloudflare, can set it. Only a valid RS256 signature from
 * the team's signing keys, bound to this application's audience tag, does.
 *
 * ponytail: node:crypto verifies RS256 over a JWK directly, so no `jose`
 * dependency. Swap it in if we ever need ES256/encrypted tokens.
 */

const JWKS_TTL_MS = 60 * 60 * 1000; // Cloudflare rotates signing keys ~every 6 weeks.
const JWKS_MIN_REFETCH_MS = 60 * 1000; // Floor on unknown-kid refetches, so a bogus
// kid stream can't turn into an outbound request flood.

type Jwks = { keys: (JsonWebKey & { kid?: string; alg?: string })[] };

let cache: { teamDomain: string; keys: Jwks['keys']; fetchedAt: number } | null = null;
let inFlight: Promise<Jwks['keys']> | null = null;

function b64urlDecode(part: string): Buffer {
  return Buffer.from(part, 'base64url');
}

async function fetchJwks(teamDomain: string): Promise<Jwks['keys']> {
  const res = await fetch(`https://${teamDomain}/cdn-cgi/access/certs`, {
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`cf-access: JWKS fetch failed with ${res.status}`);
  const body = (await res.json()) as Jwks;
  if (!Array.isArray(body.keys) || body.keys.length === 0) {
    throw new Error('cf-access: JWKS response had no keys');
  }
  return body.keys;
}

async function getKeys(teamDomain: string, force = false): Promise<Jwks['keys']> {
  const fresh =
    cache !== null &&
    cache.teamDomain === teamDomain &&
    Date.now() - cache.fetchedAt < (force ? JWKS_MIN_REFETCH_MS : JWKS_TTL_MS);
  if (fresh) return cache!.keys;

  // Collapse concurrent misses onto one request.
  inFlight ??= fetchJwks(teamDomain)
    .then((keys) => {
      cache = { teamDomain, keys, fetchedAt: Date.now() };
      return keys;
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

export type CfAccessIdentity = { sub: string; email?: string };

/**
 * Resolves to the token's identity, or throws. Callers should treat any throw
 * as "deny" — this is a gate, so it fails closed (an unreachable JWKS endpoint
 * rejects rather than admits).
 */
export async function verifyCfAccessJwt(
  token: string,
  opts: { teamDomain: string; aud: string },
): Promise<CfAccessIdentity> {
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('cf-access: malformed token');
  const [rawHeader, rawPayload, rawSig] = parts as [string, string, string];

  const header = JSON.parse(b64urlDecode(rawHeader).toString('utf8')) as {
    alg?: string;
    kid?: string;
  };
  if (header.alg !== 'RS256') throw new Error(`cf-access: unexpected alg ${header.alg}`);
  if (!header.kid) throw new Error('cf-access: token has no kid');

  const signed = Buffer.from(`${rawHeader}.${rawPayload}`, 'utf8');
  const signature = b64urlDecode(rawSig);

  let keys = await getKeys(opts.teamDomain);
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) {
    // Unknown kid usually means a rotation we haven't picked up yet.
    keys = await getKeys(opts.teamDomain, true);
    jwk = keys.find((k) => k.kid === header.kid);
  }
  if (!jwk) throw new Error('cf-access: no signing key matches kid');

  const publicKey = createPublicKey({ key: jwk, format: 'jwk' });
  if (!cryptoVerify('RSA-SHA256', signed, publicKey, signature)) {
    throw new Error('cf-access: bad signature');
  }

  const payload = JSON.parse(b64urlDecode(rawPayload).toString('utf8')) as {
    aud?: string | string[];
    iss?: string;
    exp?: number;
    nbf?: number;
    sub?: string;
    email?: string;
  };

  const aud = Array.isArray(payload.aud) ? payload.aud : payload.aud ? [payload.aud] : [];
  if (!aud.includes(opts.aud)) throw new Error('cf-access: audience mismatch');
  if (payload.iss !== `https://${opts.teamDomain}`) throw new Error('cf-access: issuer mismatch');

  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || payload.exp <= now) {
    throw new Error('cf-access: token expired');
  }
  if (typeof payload.nbf === 'number' && payload.nbf > now + 60) {
    throw new Error('cf-access: token not yet valid');
  }
  if (!payload.sub) throw new Error('cf-access: token has no subject');

  return { sub: payload.sub, email: payload.email };
}

/** Test helper: drop the cached JWKS. */
export function resetCfAccessCache(): void {
  cache = null;
  inFlight = null;
}
