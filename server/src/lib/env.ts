import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from 'dotenv';

/**
 * Loads `.env` before any module reads process.env.
 *
 * The scripts run with different working directories (`tsx src/main.ts` from
 * `server/`, `pnpm cli` from the repo root), so a fixed relative path silently
 * found nothing and config validation failed with "expected string, received
 * undefined" for every variable. Walk the couple of plausible locations instead.
 */
const here = dirname(fileURLToPath(import.meta.url));
const candidates = [
  join(here, '../../.env'), // server/.env
  join(here, '../../../.env'), // repo-root .env
  join(process.cwd(), '.env'),
];

for (const path of candidates) {
  if (existsSync(path)) {
    config({ path });
    break;
  }
}
