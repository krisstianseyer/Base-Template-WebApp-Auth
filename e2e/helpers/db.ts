import path from 'node:path';
import { Client } from 'pg';

function databaseUrl(): string {
  if (!process.env.DATABASE_URL) {
    try {
      process.loadEnvFile(path.resolve(process.cwd(), '.env'));
    } catch {
      // Fall through to the explicit error below.
    }
  }
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is required for e2e DB helpers');
  return url;
}

/**
 * Push the admin session's last factor proof 20 minutes into the past so the
 * next mutation trips `mfa_stale` and the step-up dialog has to appear.
 */
export async function ageAdminSessions(minutes = 20): Promise<void> {
  await withClient((client) =>
    client.query(
      `update sessions
          set mfa_verified_at = now() - make_interval(mins => $1)
        where kind = 'admin' and revoked_at is null`,
      [minutes],
    ),
  );
}

/**
 * Clear the recorded TOTP step for the e2e admin so each test can log in with
 * the current code instead of waiting out the replay window.
 */
export async function clearAdminTotpStep(username = 'e2e-admin'): Promise<void> {
  await withClient((client) =>
    client.query(
      `update mfa_enrollments
          set last_used_step = null
        where user_id = (select id from users where username = $1)`,
      [username],
    ),
  );
}

async function withClient(fn: (client: Client) => Promise<unknown>): Promise<void> {
  const client = new Client({ connectionString: databaseUrl() });
  await client.connect();
  try {
    await fn(client);
  } finally {
    await client.end();
  }
}
