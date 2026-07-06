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
