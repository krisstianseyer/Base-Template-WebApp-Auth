import { describe, it, expect } from 'vitest';
import { hashPassword, verifyPassword, verifyDummy } from '../../src/lib/password';

describe('password hashing', () => {
  it('hashes with argon2id and verifies', async () => {
    const hash = await hashPassword('correct horse battery staple');
    expect(hash).toMatch(/^\$argon2id\$/);
    expect(await verifyPassword(hash, 'correct horse battery staple')).toBe(true);
    expect(await verifyPassword(hash, 'wrong password entirely')).toBe(false);
  });

  it('verifyPassword returns false on malformed hash instead of throwing', async () => {
    expect(await verifyPassword('not-a-hash', 'whatever')).toBe(false);
  });

  it('verifyDummy runs without error (timing equalization)', async () => {
    await expect(verifyDummy('any password')).resolves.toBeUndefined();
  });
}, 30_000);
