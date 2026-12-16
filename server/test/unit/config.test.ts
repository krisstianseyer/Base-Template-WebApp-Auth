import { describe, it, expect, beforeAll } from 'vitest';
import { setTestEnv } from '../helpers/env';
import { loadConfig } from '../../src/config';

describe('config', () => {
  beforeAll(() => setTestEnv());

  it('loads and validates the test environment', () => {
    const config = loadConfig();
    expect(config.NODE_ENV).toBe('test');
    expect(config.currency).toBe('usd');
    expect(config.appOrigin.host).toBe('localhost:16000');
    expect(config.adminOrigin.host).toBe('localhost:16500');
  });

  it('rejects a missing required secret', () => {
    const env = { ...process.env };
    delete (env as Record<string, string | undefined>).SESSION_SECRET_PUBLIC;
    expect(() => loadConfig(env)).toThrow(/SESSION_SECRET_PUBLIC/);
  });

  it('rejects a malformed TOTP_ENC_KEY', () => {
    const env = { ...process.env, TOTP_ENC_KEY: 'too-short' };
    expect(() => loadConfig(env)).toThrow(/TOTP_ENC_KEY/);
  });

  it('rejects TURNSTILE_DEV_BYPASS=true in production', () => {
    const env = { ...process.env, NODE_ENV: 'production', TURNSTILE_DEV_BYPASS: 'true' };
    expect(() => loadConfig(env)).toThrow(/TURNSTILE_DEV_BYPASS/);
  });
});
