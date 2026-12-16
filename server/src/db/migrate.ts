import '../lib/env';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { loadConfig } from '../config';
import { getDb, closeDb } from './client';
import { sql } from 'drizzle-orm';

/**
 * Resolve migrations next to this module rather than from process.cwd(): the
 * same file runs as `server/src/db/migrate.ts` under tsx and as
 * `server/dist/db/migrate.js` in the production image, and a relative-to-cwd
 * path worked in neither container nor bundle.
 */
const migrationsFolder = join(dirname(fileURLToPath(import.meta.url)), 'migrations');

/** Applies all pending SQL migrations, ensuring required extensions first. */
async function run(): Promise<void> {
  const config = loadConfig();
  const db = getDb(config.DATABASE_URL);

  // Extensions the schema depends on.
  await db.execute(sql`CREATE EXTENSION IF NOT EXISTS citext`);
  await db.execute(sql`CREATE EXTENSION IF NOT EXISTS pgcrypto`);

  await migrate(db, { migrationsFolder });
  console.log('migrations applied');
  await closeDb();
}

run().catch((err) => {
  console.error('migration failed:', err);
  process.exit(1);
});
