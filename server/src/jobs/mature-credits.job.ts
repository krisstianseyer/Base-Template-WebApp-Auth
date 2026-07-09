import type PgBoss from 'pg-boss';
import type { FastifyBaseLogger } from 'fastify';
import type { CreditService } from '../services/credit.service';
import type { SettingsService } from '../services/settings.service';
import { QUEUES } from './queue';

/**
 * Registers the daily credit-maturation worker. Pending referral credits past
 * their hold window whose referred subscription is still in good standing are
 * promoted to payable, applied to the referrer's Stripe customer balance, then
 * marked paid; otherwise they are voided (row kept, never deleted).
 *
 * The heavy lifting lives in `credit.matureCredits` so the CLI and any manual
 * trigger run the exact same code path as the scheduled job.
 */
export async function registerMatureCreditsWorker(
  boss: PgBoss,
  credit: CreditService,
  log: FastifyBaseLogger,
  settings: SettingsService
): Promise<void> {
  await boss.work(QUEUES.matureCredits, async () => {
    // Maintenance mode pauses scheduled jobs; skip and let the next tick
    // pick up where it left off once maintenance ends.
    if (await settings.get('maintenance_mode')) {
      log.info('maintenance mode active; skipping credit maturation run');
      return;
    }
    const result = await credit.matureCredits();
    log.info(result, 'credit maturation run complete');
  });
  // Daily at 03:00 UTC. Idempotent: re-running only affects rows past hold.
  await boss.schedule(QUEUES.matureCredits, '0 3 * * *', {}, { tz: 'UTC' });
}
