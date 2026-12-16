import {
  createHash,
  createHmac,
  randomBytes,
  createCipheriv,
  createDecipheriv,
  timingSafeEqual,
} from 'node:crypto';

/** SHA-256 hex hash for opaque tokens/codes stored at rest. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** URL-safe random token (default 32 bytes => 43 base64url chars). */
export function generateToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

/** Numeric OTP of `digits` length, uniform, zero-padded. */
export function generateNumericCode(digits: number): string {
  // 32 random bits cap the usable space at 10 digits; at 10 the rejection limit
  // computes to 0 and the loop can never terminate.
  if (!Number.isInteger(digits) || digits < 1 || digits > 9) {
    throw new Error('generateNumericCode supports 1..9 digits');
  }
  const max = 10 ** digits;
  // Rejection sampling to avoid modulo bias.
  let n: number;
  do {
    n = randomBytes(4).readUInt32BE(0);
  } while (n >= Math.floor(0xffffffff / max) * max);
  return (n % max).toString().padStart(digits, '0');
}

/** base58 code (no 0/O/I/l), unguessable. Referral codes and MFA recovery codes. */
const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
// 256 is not a multiple of 58, so a plain `byte % 58` makes the first 24 letters
// of the alphabet ~25% likelier than the rest. Recovery codes are built from
// this and they bypass the second factor, so drop the biased tail of the byte
// range instead of shipping a search space that is cheaper than it looks.
const BASE58_LIMIT = 256 - (256 % BASE58.length);
export function generateBase58(length = 10): string {
  let out = '';
  while (out.length < length) {
    for (const b of randomBytes(length)) {
      if (b >= BASE58_LIMIT) continue;
      out += BASE58[b % BASE58.length];
      if (out.length === length) break;
    }
  }
  return out;
}

/** HMAC-sign a cookie value with a namespace secret: `value.sig` (base64url). */
export function signValue(value: string, secret: string): string {
  const sig = createHmac('sha256', secret).update(value).digest('base64url');
  return `${value}.${sig}`;
}

/** Verify and unwrap an HMAC-signed cookie value; null if tampered. */
export function unsignValue(signed: string, secret: string): string | null {
  const idx = signed.lastIndexOf('.');
  if (idx <= 0) return null;
  const value = signed.slice(0, idx);
  const sig = signed.slice(idx + 1);
  const expected = createHmac('sha256', secret).update(value).digest('base64url');
  if (!safeEqual(sig, expected)) return null;
  return value;
}

/** Constant-time string comparison. */
export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

// --- AES-256-GCM at-rest encryption (TOTP secrets) -----------------------
// Format: base64( iv[12] | authTag[16] | ciphertext )

export function encryptSecret(plaintext: string, keyBase64: string): string {
  const key = Buffer.from(keyBase64, 'base64');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, ct]).toString('base64');
}

export function decryptSecret(payload: string, keyBase64: string): string {
  const key = Buffer.from(keyBase64, 'base64');
  const raw = Buffer.from(payload, 'base64');
  // Without an explicit length, Node accepts any GCM tag size it allows — down
  // to 4 bytes — so a truncated payload is authenticated by a tag weak enough
  // to forge. Reject anything that is not the full 12 + 16 header we wrote, and
  // pin the tag length so a short tag can never be substituted for a real one.
  if (raw.length < 28) throw new Error('malformed encrypted payload');
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const ct = raw.subarray(28);
  const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
}
