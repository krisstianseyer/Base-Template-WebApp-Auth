import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['test/**/*.test.ts'],
    setupFiles: ['test/helpers/setup.ts'],
    hookTimeout: 30_000,
    testTimeout: 30_000,
    pool: 'forks',
    // Integration tests share one Postgres database and truncate between files,
    // so files must not run in parallel (Vitest 4 replaced poolOptions.singleFork).
    fileParallelism: false,
  },
});
