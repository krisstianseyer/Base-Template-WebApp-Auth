import { eq } from 'drizzle-orm';
import type { Database } from '../db/client';
import { appSettings } from '../db/schema/index';

/** Admin-tunable knobs with safe defaults. Read at decision time, not boot. */
export const SETTING_DEFAULTS = {
  lockout_threshold: 5,
  lockout_duration_minutes: 15,
  username_cooldown_days: 90,
  username_reservation_days: 90,
  active_user_days: 30,
  password_reset_per_hour: 3,
  maintenance_mode: false,
  maintenance_message: 'Auth Template is offline for scheduled maintenance. Back shortly.',
  // Retention windows (days). Sessions/revoked sessions, expired single-use
  // tokens, and Stripe webhook payloads are pruned daily; audit_log is kept.
  session_retention_days: 30,
  token_retention_days: 7,
  webhook_retention_days: 90,
} as const;

export type SettingKey = keyof typeof SETTING_DEFAULTS;

// Settings changed on one instance were invisible to every other instance for
// the process lifetime, which for `maintenance_mode` and `lockout_threshold`
// means a security control that reads as applied but isn't.
// ponytail: a TTL, not pub/sub invalidation — 30s of staleness on an admin knob
// costs nothing, and there's no cache-bus to maintain.
const CACHE_TTL_MS = 30_000;

export function createSettingsService(db: Database) {
  const cache = new Map<string, { value: unknown; expiresAt: number }>();

  return {
    async get<K extends SettingKey>(key: K): Promise<(typeof SETTING_DEFAULTS)[K]> {
      const hit = cache.get(key);
      if (hit && hit.expiresAt > Date.now()) return hit.value as (typeof SETTING_DEFAULTS)[K];
      const row = await db
        .select({ value: appSettings.value })
        .from(appSettings)
        .where(eq(appSettings.key, key))
        .limit(1);
      const value = (row[0]?.value ?? SETTING_DEFAULTS[key]) as (typeof SETTING_DEFAULTS)[K];
      cache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
      return value;
    },

    async set(key: SettingKey, value: unknown): Promise<void> {
      await db
        .insert(appSettings)
        .values({ key, value })
        .onConflictDoUpdate({ target: appSettings.key, set: { value, updatedAt: new Date() } });
      cache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
    },

    clearCache() {
      cache.clear();
    },
  };
}

export type SettingsService = ReturnType<typeof createSettingsService>;
