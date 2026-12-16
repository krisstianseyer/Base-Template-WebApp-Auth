import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  schema: './src/db/schema/index.ts',
  out: './src/db/migrations',
  dialect: 'postgresql',
  dbCredentials: {
    url: process.env.DATABASE_URL ?? 'postgres://auth:auth@localhost:16020/auth_template',
  },
  casing: 'snake_case',
  verbose: true,
  strict: true,
});
