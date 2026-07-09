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
} as const;

export type SettingKey = keyof typeof SETTING_DEFAULTS;

export function createSettingsService(db: Database) {
  const cache = new Map<string, unknown>();

  return {
    async get<K extends SettingKey>(key: K): Promise<(typeof SETTING_DEFAULTS)[K]> {
      if (cache.has(key)) return cache.get(key) as (typeof SETTING_DEFAULTS)[K];
      const row = await db
        .select({ value: appSettings.value })
        .from(appSettings)
        .where(eq(appSettings.key, key))
        .limit(1);
      const value = (row[0]?.value ?? SETTING_DEFAULTS[key]) as (typeof SETTING_DEFAULTS)[K];
      cache.set(key, value);
      return value;
    },

    async set(key: SettingKey, value: unknown): Promise<void> {
      await db
        .insert(appSettings)
        .values({ key, value })
        .onConflictDoUpdate({ target: appSettings.key, set: { value, updatedAt: new Date() } });
      cache.set(key, value);
    },

    clearCache() {
      cache.clear();
    },
  };
}

export type SettingsService = ReturnType<typeof createSettingsService>;
