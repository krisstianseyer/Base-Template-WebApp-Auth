import { customType, timestamp, uuid } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

/** citext: case-insensitive text. Requires `CREATE EXTENSION citext`. */
export const citext = customType<{ data: string; driverData: string }>({
  dataType() {
    return 'citext';
  },
});

/** Standard primary key: uuid default gen_random_uuid(). */
export const primaryId = () =>
  uuid('id').primaryKey().default(sql`gen_random_uuid()`);

/** created_at timestamptz default now(). */
export const createdAt = () =>
  timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

export const tstz = (name: string) => timestamp(name, { withTimezone: true });
