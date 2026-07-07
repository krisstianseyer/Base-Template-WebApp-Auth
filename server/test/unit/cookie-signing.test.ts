import { describe, it, expect } from 'vitest';
import { signValue, unsignValue } from '../../src/lib/crypto';

describe('cookie signing', () => {
  const secret = 'test-secret-for-signing';

  it('round-trips a signed value', () => {
    const signed = signValue('token-value', secret);
    expect(unsignValue(signed, secret)).toBe('token-value');
  });

  it('rejects tampered values', () => {
    const signed = signValue('token-value', secret);
    expect(unsignValue(signed.replace('token', 'other'), secret)).toBeNull();
  });

  it('rejects values signed with a different secret (namespace isolation)', () => {
    const signed = signValue('token-value', 'public-secret');
    expect(unsignValue(signed, 'admin-secret')).toBeNull();
  });

  it('rejects garbage', () => {
    expect(unsignValue('no-dot-here', secret)).toBeNull();
    expect(unsignValue('', secret)).toBeNull();
  });
});
