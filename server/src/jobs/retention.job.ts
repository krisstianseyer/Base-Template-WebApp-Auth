import type PgBoss from 'pg-boss';
import type { FastifyBaseLogger } from 'fastify';
import type { RetentionService } from '../services/retention.service';
import { QUEUES } from './queue';

/**
 * Daily retention worker. Unlike the billing jobs this must run during
 * maintenance too: a long outage shouldn't leave months of expired sessions and
 * webhook payloads behind.
 */
export async function registerRetentionWorker(
  boss: PgBoss,
  retention: RetentionService,
  log: FastifyBaseLogger,
): Promise<void> {
  await boss.work(QUEUES.retention, async () => {
    const result = await retention.run();
    log.info(result, 'retention run complete');
  });
  // Daily at 04:00 UTC, after the billing jobs.
  await boss.schedule(QUEUES.retention, '0 4 * * *', {}, { tz: 'UTC' });
}
