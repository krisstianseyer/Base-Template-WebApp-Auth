import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { loadConfig } from '../config';
import { getDb, getPool, closeDb } from './client';
import { sql } from 'drizzle-orm';

/** Applies all pending SQL migrations, ensuring required extensions first. */
async function run(): Promise<void> {
  const config = loadConfig();
  const db = getDb(config.DATABASE_URL);

  // Extensions the schema depends on.
  await db.execute(sql`CREATE EXTENSION IF NOT EXISTS citext`);
  await db.execute(sql`CREATE EXTENSION IF NOT EXISTS pgcrypto`);

  await migrate(db, { migrationsFolder: './src/db/migrations' });
  // eslint-disable-next-line no-console
  console.log('migrations applied');
  await getPool()?.end();
  await closeDb();
}

run().catch((err) => {
  console.error('migration failed:', err);
  process.exit(1);
});
