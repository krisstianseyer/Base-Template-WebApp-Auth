import type { Services } from '../../services/index';
import type { AdminService } from '../../services/admin.service';
import type { PlanCode } from '../../db/schema/index';

/**
 * Declarative registry of admin CLI commands. Each entry names the exact
 * `admin.service` method it delegates to (`method`) and a thin `call` that
 * invokes that method. The web routes call the same methods, and
 * test/integration/admin-parity.test.ts walks this table to prove neither side
 * reimplements the logic.
 */
export interface CliCommand {
  name: string;
  /** The admin.service method both this command AND the matching web route call. */
  method: keyof AdminService;
  summary: string;
  args: { name: string; required: boolean }[];
  options?: { flag: string; description: string }[];
  call(services: Services, actorUserId: string, args: string[], opts: Record<string, string>): Promise<unknown>;
}

function n(v: string, field: string): number {
  const parsed = Number(v);
  if (!Number.isFinite(parsed)) throw new Error(`${field} must be a number`);
  return parsed;
}

export const CLI_COMMANDS: CliCommand[] = [
  {
    name: 'user:disable',
    method: 'disableUser',
    summary: 'Disable a user account (revokes sessions)',
    args: [{ name: 'userId', required: true }],
    call: (s, actor, [userId]) => s.admin.disableUser(actor, userId!),
  },
  {
    name: 'user:enable',
    method: 'enableUser',
    summary: 'Re-enable a disabled user account',
    args: [{ name: 'userId', required: true }],
    call: (s, actor, [userId]) => s.admin.enableUser(actor, userId!),
  },
  {
    name: 'user:force-password-reset',
    method: 'forcePasswordReset',
    summary: 'Force a user to change their password on next login',
    args: [{ name: 'userId', required: true }],
    call: (s, actor, [userId]) => s.admin.forcePasswordReset(actor, userId!),
  },
  {
    name: 'user:reset-mfa',
    method: 'resetMfa',
    summary: 'Remove all MFA enrollments for a user',
    args: [{ name: 'userId', required: true }],
    call: (s, actor, [userId]) => s.admin.resetMfa(actor, userId!),
  },
  {
    name: 'user:edit',
    method: 'editUser',
    summary: 'Edit user profile fields',
    args: [{ name: 'userId', required: true }],
    options: [{ flag: '--username <username>', description: 'New username' }],
    call: (s, actor, [userId], opts) => s.admin.editUser(actor, userId!, { username: opts.username }),
  },
  {
    name: 'user:force-logout',
    method: 'forceLogout',
    summary: 'Revoke all of a user’s sessions',
    args: [{ name: 'userId', required: true }],
    call: (s, actor, [userId]) => s.admin.forceLogout(actor, userId!),
  },
  {
    name: 'user:promote',
    method: 'promoteAdmin',
    summary: 'Promote a user to admin',
    args: [{ name: 'userId', required: true }],
    call: (s, actor, [userId]) => s.admin.promoteAdmin(actor, userId!),
  },
  {
    name: 'user:demote',
    method: 'demoteAdmin',
    summary: 'Demote an admin to a regular user',
    args: [{ name: 'userId', required: true }],
    call: (s, actor, [userId]) => s.admin.demoteAdmin(actor, userId!),
  },
  {
    name: 'payment:retry',
    method: 'retryPayment',
    summary: 'Retry a failed payment/invoice',
    args: [{ name: 'paymentId', required: true }],
    call: (s, actor, [paymentId]) => s.admin.retryPayment(actor, paymentId!),
  },
  {
    name: 'payment:refund',
    method: 'refundPayment',
    summary: 'Refund a payment',
    args: [{ name: 'paymentId', required: true }],
    options: [{ flag: '--reason <reason>', description: 'Refund reason' }],
    call: (s, actor, [paymentId], opts) => s.admin.refundPayment(actor, paymentId!, opts.reason),
  },
  {
    name: 'subscription:change-tier',
    method: 'changeSubscriptionTier',
    summary: 'Change a user’s subscription tier',
    args: [
      { name: 'userId', required: true },
      { name: 'planCode', required: true },
    ],
    call: (s, actor, [userId, planCode]) => s.admin.changeSubscriptionTier(actor, userId!, planCode as PlanCode),
  },
  {
    name: 'subscription:pause',
    method: 'pauseSubscription',
    summary: 'Pause a subscription',
    args: [{ name: 'userId', required: true }],
    call: (s, actor, [userId]) => s.admin.pauseSubscription(actor, userId!),
  },
  {
    name: 'subscription:cancel',
    method: 'cancelSubscription',
    summary: 'Cancel a subscription at period end',
    args: [{ name: 'userId', required: true }],
    call: (s, actor, [userId]) => s.admin.cancelSubscription(actor, userId!),
  },
  {
    name: 'subscription:reactivate',
    method: 'reactivateSubscription',
    summary: 'Reactivate a cancelled/paused subscription',
    args: [{ name: 'userId', required: true }],
    call: (s, actor, [userId]) => s.admin.reactivateSubscription(actor, userId!),
  },
  {
    name: 'subscription:comp',
    method: 'compSubscription',
    summary: 'Comp free paid-tier access until a date (ISO 8601)',
    args: [
      { name: 'userId', required: true },
      { name: 'until', required: true },
    ],
    options: [{ flag: '--plan <planCode>', description: 'Plan to comp (default pro)' }],
    call: (s, actor, [userId, until], opts) =>
      s.admin.compSubscription(actor, userId!, new Date(until!), (opts.plan as PlanCode) ?? 'pro'),
  },
  {
    name: 'referral:void-attribution',
    method: 'voidAttribution',
    summary: 'Void a referral attribution (and any held credit)',
    args: [
      { name: 'attributionId', required: true },
      { name: 'reason', required: true },
    ],
    call: (s, actor, [attributionId, reason]) => s.admin.voidAttribution(actor, attributionId!, reason!),
  },
  {
    name: 'referral:regenerate-code',
    method: 'regenerateReferralCode',
    summary: 'Regenerate a user’s referral code',
    args: [{ name: 'userId', required: true }],
    call: (s, actor, [userId]) => s.admin.regenerateReferralCode(actor, userId!),
  },
  {
    name: 'credit:grant',
    method: 'grantCredit',
    summary: 'Grant a credit (reason required)',
    args: [
      { name: 'userId', required: true },
      { name: 'amountCents', required: true },
      { name: 'reason', required: true },
    ],
    call: (s, actor, [userId, amount, reason]) =>
      s.admin.grantCredit(actor, userId!, n(amount!, 'amountCents'), reason!),
  },
  {
    name: 'credit:revoke',
    method: 'revokeCredit',
    summary: 'Revoke/adjust a credit (reason required)',
    args: [
      { name: 'userId', required: true },
      { name: 'amountCents', required: true },
      { name: 'reason', required: true },
    ],
    call: (s, actor, [userId, amount, reason]) =>
      s.admin.revokeCredit(actor, userId!, n(amount!, 'amountCents'), reason!),
  },
  {
    name: 'credit:comp-grant',
    method: 'compCreditGrant',
    summary: 'Grant comp credits that fund paid-plan access, burned monthly (reason required)',
    args: [
      { name: 'userId', required: true },
      { name: 'amountCents', required: true },
      { name: 'reason', required: true },
    ],
    options: [{ flag: '--plan <planCode>', description: 'Plan to fund (default: current paid plan, else pro)' }],
    call: (s, actor, [userId, amount, reason], opts) =>
      s.admin.compCreditGrant(actor, userId!, n(amount!, 'amountCents'), opts.plan as PlanCode | undefined, reason!),
  },
  {
    name: 'credit:comp-revoke',
    method: 'compCreditRevoke',
    summary: 'Reduce a comp-credit balance (reason required)',
    args: [
      { name: 'userId', required: true },
      { name: 'amountCents', required: true },
      { name: 'reason', required: true },
    ],
    call: (s, actor, [userId, amount, reason]) =>
      s.admin.compCreditRevoke(actor, userId!, n(amount!, 'amountCents'), reason!),
  },
  {
    name: 'referral-config:set',
    method: 'setProgramConfig',
    summary: 'Edit referral program rules (JSON object of changed fields)',
    args: [{ name: 'json', required: true }],
    call: (s, actor, [json]) => s.admin.setProgramConfig(actor, JSON.parse(json!)),
  },
  {
    name: 'maintenance:set',
    method: 'setMaintenanceMode',
    summary: 'Toggle maintenance mode (blocks public logins, force-logs-out users, pauses jobs)',
    args: [{ name: 'enabled', required: true }],
    call: (s, actor, [enabled]) => s.admin.setMaintenanceMode(actor, enabled === 'true'),
  },
  {
    name: 'broadcast:schedule',
    method: 'scheduleBroadcast',
    summary: 'Schedule an email broadcast to every active user with a verified primary email',
    args: [
      { name: 'subject', required: true },
      { name: 'bodyText', required: true },
      { name: 'sendAt', required: true },
    ],
    call: (s, actor, [subject, bodyText, sendAt]) =>
      s.admin.scheduleBroadcast(actor, { subject: subject!, bodyText: bodyText!, sendAt: sendAt! }),
  },
  {
    name: 'broadcast:list',
    method: 'listBroadcasts',
    summary: 'List scheduled/sent broadcasts, newest first',
    args: [],
    options: [{ flag: '--limit <n>', description: 'Max rows (default 50)' }],
    call: (s, _actor, _args, opts) => s.admin.listBroadcasts(opts.limit ? n(opts.limit, 'limit') : 50),
  },
  {
    name: 'broadcast:cancel',
    method: 'cancelBroadcast',
    summary: 'Cancel a scheduled broadcast that has not started sending',
    args: [{ name: 'broadcastId', required: true }],
    call: (s, actor, [broadcastId]) => s.admin.cancelBroadcast(actor, broadcastId!),
  },
];
