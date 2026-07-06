import { setTestEnv } from './env';

// Ensure config-validating env vars exist before any module reads process.env.
setTestEnv();
