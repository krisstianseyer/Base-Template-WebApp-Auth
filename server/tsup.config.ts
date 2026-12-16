import { defineConfig } from 'tsup';

/**
 * Production bundle. `tsx` remains the dev runner (no build step while editing);
 * this produces a single ESM entry that plain `node` can execute, which the
 * previous `tsc` output could not (Bundler module resolution + extensionless
 * relative imports are not valid Node ESM).
 *
 * node_modules stay external so native/prebuilt deps (argon2, pg) load normally;
 * the container installs production dependencies.
 */
export default defineConfig({
  entry: ['src/main.ts', 'src/db/migrate.ts', 'src/db/seed.ts', 'src/cli/index.ts'],
  format: ['esm'],
  target: 'node22',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  splitting: false,
  skipNodeModulesBundle: true,
  // The workspace package is TypeScript source, not a built artifact; externalising
  // it produced `ERR_MODULE_NOT_FOUND` for shared/src/api-types at runtime.
  noExternal: ['@auth-template/shared'],
  // tsup's default banner for ESM is unnecessary; package.json already has "type": "module".
});
