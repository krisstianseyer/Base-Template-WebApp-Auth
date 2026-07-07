import argon2 from 'argon2';

/** OWASP argon2id baseline: 64 MiB memory, 3 iterations, parallelism 4. */
const ARGON_OPTS: argon2.Options = {
  type: argon2.argon2id,
  memoryCost: 65536,
  timeCost: 3,
  parallelism: 4,
};

// Precomputed dummy hash to spend equivalent time when the user doesn't exist,
// so login timing can't distinguish "unknown user" from "wrong password".
let dummyHash: string | null = null;

export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, ARGON_OPTS);
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, password);
  } catch {
    return false;
  }
}

/** Always-run verify against a dummy hash to equalize timing for unknown users. */
export async function verifyDummy(password: string): Promise<void> {
  if (!dummyHash) dummyHash = await argon2.hash('dummy-password-for-timing', ARGON_OPTS);
  await verifyPassword(dummyHash, password);
}
