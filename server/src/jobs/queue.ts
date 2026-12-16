import PgBoss from 'pg-boss';
import type { FastifyBaseLogger } from 'fastify';
import type { AppConfig } from '../config';
import type { Services } from '../services/index';
import { registerSendEmailWorker } from './send-email.job';
import { registerMatureCreditsWorker } from './mature-credits.job';
import { registerCompBurnWorker } from './comp-burn.job';
import { registerBroadcastWorker } from './broadcast.job';
import { registerRetentionWorker } from './retention.job';

let boss: PgBoss | null = null;

export const QUEUES = {
  sendEmail: 'send-email',
  matureCredits: 'mature-credits',
  compBurn: 'comp-burn',
  broadcast: 'broadcast',
  retention: 'retention',
} as const;

/** Returns the running pg-boss instance, or null if the queue isn't started. */
export function getBoss(): PgBoss | null {
  return boss;
}

/**
 * Starts pg-boss on the existing Postgres. Registers workers. Safe to call when
 * Postgres is unavailable — the caller logs and continues without background jobs.
 */
export async function startQueue(
  config: AppConfig,
  log: FastifyBaseLogger,
  services?: Services
): Promise<PgBoss | null> {
  if (boss) return boss;
  boss = new PgBoss({ connectionString: config.DATABASE_URL, schema: 'pgboss' });
  boss.on('error', (err) => log.error({ err }, 'pg-boss error'));
  await boss.start();
  await boss.createQueue(QUEUES.sendEmail);
  await boss.createQueue(QUEUES.matureCredits);
  await boss.createQueue(QUEUES.compBurn);
  await boss.createQueue(QUEUES.broadcast);
  await boss.createQueue(QUEUES.retention);
  if (services) {
    await registerSendEmailWorker(boss, config, log);
    await registerMatureCreditsWorker(boss, services.credit, log, services.settings);
    await registerCompBurnWorker(boss, services.credit, log, services.settings);
    await registerBroadcastWorker(boss, services.db, services.email, log);
    await registerRetentionWorker(boss, services.retention, log);
  }
  log.info('pg-boss started');
  return boss;
}

export async function stopQueue(): Promise<void> {
  if (boss) {
    await boss.stop({ graceful: true });
    boss = null;
  }
}

/** Enqueue a job; no-ops (returns null) if the queue isn't running. */
export async function enqueue<T extends object>(
  queue: string,
  data: T,
  options?: PgBoss.SendOptions
): Promise<string | null> {
  if (!boss) return null;
  return boss.send(queue, data, options ?? {});
}
