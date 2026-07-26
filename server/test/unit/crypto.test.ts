import { describe, it, expect } from 'vitest';
import {
  hashToken,
  generateToken,
  generateNumericCode,
  generateBase58,
  encryptSecret,
  decryptSecret,
  safeEqual,
} from '../../src/lib/crypto';

const KEY = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';

describe('crypto', () => {
  it('hashes tokens deterministically', () => {
    expect(hashToken('abc')).toBe(hashToken('abc'));
    expect(hashToken('abc')).not.toBe(hashToken('abd'));
  });

  it('generates url-safe tokens of expected size', () => {
    const t = generateToken(32);
    expect(t).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(t.length).toBeGreaterThanOrEqual(42);
  });

  it('generates numeric codes of the requested length', () => {
    for (let i = 0; i < 50; i++) {
      expect(generateNumericCode(8)).toMatch(/^\d{8}$/);
    }
  });

  it('generates base58 codes without ambiguous chars', () => {
    const c = generateBase58(10);
    expect(c).toHaveLength(10);
    expect(c).not.toMatch(/[0OIl]/);
  });

  it('generates base58 codes without modulo bias', () => {
    // `byte % 58` makes the first 24 letters of the alphabet 25% likelier than
    // the rest. MFA recovery codes are built from this, so the distribution is
    // the property worth asserting, not only the charset.
    const counts = new Map<string, number>();
    for (let i = 0; i < 6000; i++) {
      for (const ch of generateBase58(58)) counts.set(ch, (counts.get(ch) ?? 0) + 1);
    }
    const values = [...counts.values()];
    expect(values).toHaveLength(58);
    // ~6000 expected per character; sampling noise stays well under 15%, the
    // 25% skew of the biased version does not.
    expect(Math.max(...values) / Math.min(...values)).toBeLessThan(1.15);
  });

  it('round-trips AES-256-GCM encryption', () => {
    const secret = 'JBSWY3DPEHPK3PXP';
    const enc = encryptSecret(secret, KEY);
    expect(enc).not.toContain(secret);
    expect(decryptSecret(enc, KEY)).toBe(secret);
  });

  it('rejects tampered ciphertext', () => {
    const enc = encryptSecret('secret-value', KEY);
    const tampered = enc.slice(0, -4) + 'AAAA';
    expect(() => decryptSecret(tampered, KEY)).toThrow();
  });

  it('compares in constant time', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
  });
});
