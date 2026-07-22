import type PgBoss from 'pg-boss';
import type { FastifyBaseLogger } from 'fastify';
import type { CreditService } from '../services/credit.service';
import type { SettingsService } from '../services/settings.service';
import { QUEUES } from './queue';

/**
 * Registers the daily comp-burn worker. Comped subscriptions funded by an
 * admin-granted comp balance get one plan price deducted per 30-day period,
 * extending `compedUntil`; when the balance can no longer cover a period the
 * user is warned by email and access lapses once `compedUntil` passes.
 *
 * The heavy lifting lives in `credit.burnComp` so a grant, the CLI, and the
 * scheduled job all run the same code path.
 */
export async function registerCompBurnWorker(
  boss: PgBoss,
  credit: CreditService,
  log: FastifyBaseLogger,
  settings: SettingsService
): Promise<void> {
  await boss.work(QUEUES.compBurn, async () => {
    // Maintenance mode pauses scheduled jobs; skip and let the next tick
    // pick up where it left off once maintenance ends.
    if (await settings.get('maintenance_mode')) {
      log.info('maintenance mode active; skipping comp-burn run');
      return;
    }
    const result = await credit.burnComp();
    log.info(result, 'comp-burn run complete');
  });
  // Daily at 03:30 UTC. Idempotent: covered periods are skipped by design.
  await boss.schedule(QUEUES.compBurn, '30 3 * * *', {}, { tz: 'UTC' });
}
