import 'dotenv/config';
import { loadConfig } from './config';
import { getDb, closeDb } from './db/client';
import { buildApp } from './app';
import { startQueue, stopQueue } from './jobs/queue';

async function main(): Promise<void> {
  const config = loadConfig();
  const db = getDb(config.DATABASE_URL);
  const app = await buildApp({ config, db });

  // Background jobs (email send, credit maturation). Best-effort in dev.
  await startQueue(config, app.log, app.services).catch((err) => {
    app.log.error({ err }, 'queue failed to start; continuing without background jobs');
  });

  const close = async () => {
    app.log.info('shutting down');
    await app.close();
    await stopQueue().catch(() => undefined);
    await closeDb().catch(() => undefined);
    process.exit(0);
  };
  process.on('SIGINT', close);
  process.on('SIGTERM', close);

  await app.listen({ port: config.PORT, host: '0.0.0.0' });
  app.log.info(`server listening on :${config.PORT}`);
}

main().catch((err) => {
  console.error('fatal boot error:', err);
  process.exit(1);
});
