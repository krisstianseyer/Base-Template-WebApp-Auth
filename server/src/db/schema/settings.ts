import { pgTable, text, jsonb } from 'drizzle-orm/pg-core';
import { createdAt, primaryId, tstz } from './_helpers';

/** Admin-tunable knobs: lockout threshold/duration, "active user" window, etc. */
export const appSettings = pgTable('app_settings', {
  id: primaryId(),
  key: text('key').notNull().unique(),
  value: jsonb('value').notNull(),
  updatedAt: tstz('updated_at').notNull().defaultNow(),
  createdAt: createdAt(),
});
