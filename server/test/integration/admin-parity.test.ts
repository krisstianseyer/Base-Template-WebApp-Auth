import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CLI_COMMANDS } from '../../src/cli/admin/commands';
import { createAdminService, type AdminService } from '../../src/services/admin.service';

const here = path.dirname(fileURLToPath(import.meta.url));
const managementSrc = readFileSync(
  path.resolve(here, '../../src/routes/admin/management.ts'),
  'utf8'
);

// admin.service is a plain factory; a stub deps object is enough to enumerate
// its method surface (no method is invoked here).
const adminMethods = new Set(
  Object.keys(createAdminService({} as never) as AdminService)
);

/**
 * The full list of state-mutating admin actions from plan §11. Each must:
 *  (1) exist as an admin.service method,
 *  (2) have a CLI command delegating to that exact method,
 *  (3) be referenced by the web management routes (delegation, not re-impl).
 */
const MUTATIONS: { cli: string; method: keyof AdminService }[] = [
  { cli: 'user:disable', method: 'disableUser' },
  { cli: 'user:enable', method: 'enableUser' },
  { cli: 'user:force-password-reset', method: 'forcePasswordReset' },
  { cli: 'user:reset-mfa', method: 'resetMfa' },
  { cli: 'user:edit', method: 'editUser' },
  { cli: 'user:force-logout', method: 'forceLogout' },
  { cli: 'user:promote', method: 'promoteAdmin' },
  { cli: 'user:demote', method: 'demoteAdmin' },
  { cli: 'payment:retry', method: 'retryPayment' },
  { cli: 'payment:refund', method: 'refundPayment' },
  { cli: 'subscription:change-tier', method: 'changeSubscriptionTier' },
  { cli: 'subscription:pause', method: 'pauseSubscription' },
  { cli: 'subscription:cancel', method: 'cancelSubscription' },
  { cli: 'subscription:reactivate', method: 'reactivateSubscription' },
  { cli: 'subscription:comp', method: 'compSubscription' },
  { cli: 'referral:void-attribution', method: 'voidAttribution' },
  { cli: 'referral:regenerate-code', method: 'regenerateReferralCode' },
  { cli: 'credit:grant', method: 'grantCredit' },
  { cli: 'credit:revoke', method: 'revokeCredit' },
  { cli: 'credit:comp-grant', method: 'compCreditGrant' },
  { cli: 'credit:comp-revoke', method: 'compCreditRevoke' },
  { cli: 'referral-config:set', method: 'setProgramConfig' },
  { cli: 'maintenance:set', method: 'setMaintenanceMode' },
  { cli: 'broadcast:schedule', method: 'scheduleBroadcast' },
  { cli: 'broadcast:list', method: 'listBroadcasts' },
  { cli: 'broadcast:cancel', method: 'cancelBroadcast' },
];

describe('admin CLI / web parity (plan §11)', () => {
  const cliByName = new Map(CLI_COMMANDS.map((c) => [c.name, c]));

  it.each(MUTATIONS)('$cli delegates to admin.service.$method', ({ cli, method }) => {
    // (1) admin.service exposes the method.
    expect(adminMethods.has(method)).toBe(true);
    // (2) A CLI command exists and declares the same method.
    const cmd = cliByName.get(cli);
    expect(cmd, `missing CLI command ${cli}`).toBeDefined();
    expect(cmd!.method).toBe(method);
    // (3) The web routes reference the same method (delegation, not re-impl).
    expect(managementSrc.includes(method), `route missing ${method}`).toBe(true);
  });

  it('every CLI command maps to a real admin.service method', () => {
    for (const cmd of CLI_COMMANDS) {
      expect(adminMethods.has(cmd.method), `${cmd.name} -> ${cmd.method}`).toBe(true);
    }
  });

  it('covers exactly the §11 mutation set (no orphan CLI commands)', () => {
    expect(new Set(CLI_COMMANDS.map((c) => c.name))).toEqual(new Set(MUTATIONS.map((m) => m.cli)));
  });
});
