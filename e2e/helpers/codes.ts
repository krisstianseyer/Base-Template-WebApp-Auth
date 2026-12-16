import { createHmac } from 'node:crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Decode(input: string): Buffer {
  const clean = input.replace(/=+$/, '').toUpperCase().replace(/\s+/g, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of clean) {
    const index = ALPHABET.indexOf(char);
    if (index < 0) throw new Error(`Invalid base32 character: ${char}`);
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

/** RFC 6238 TOTP (SHA-1, 6 digits, 30s). `offsetSeconds` shifts the time step. */
export function totp(secret: string, offsetSeconds = 0): string {
  const counter = Math.floor((Date.now() + offsetSeconds * 1000) / 1000 / 30);
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac('sha1', base32Decode(secret)).update(buffer).digest();
  const start = digest[digest.length - 1]! & 0x0f;
  const code =
    (((digest[start]! & 0x7f) << 24) |
      (digest[start + 1]! << 16) |
      (digest[start + 2]! << 8) |
      digest[start + 3]!) %
    1_000_000;
  return String(code).padStart(6, '0');
}

export const E2E_ADMIN_TOTP_SECRET = process.env.E2E_ADMIN_TOTP_SECRET ?? 'JBSWY3DPEHPK3PXP';
