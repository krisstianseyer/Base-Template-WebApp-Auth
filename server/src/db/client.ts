import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema/index';

export type Database = NodePgDatabase<typeof schema>;

let pool: pg.Pool | null = null;
let db: Database | null = null;

export function createPool(connectionString: string): pg.Pool {
  return new pg.Pool({
    connectionString,
    max: 10,
    // Managed PG in production requires TLS; the CA cert is supplied via the
    // connection string (`sslmode=require`) or PGSSLROOTCERT. Locally, no TLS.
    ssl: connectionString.includes('sslmode=require') ? { rejectUnauthorized: true } : undefined,
  });
}

export function getDb(connectionString: string): Database {
  if (!db) {
    pool = createPool(connectionString);
    db = drizzle(pool, { schema, casing: 'snake_case' });
  }
  return db;
}

export function getPool(): pg.Pool | null {
  return pool;
}

export async function closeDb(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
    db = null;
  }
}

export { schema };
