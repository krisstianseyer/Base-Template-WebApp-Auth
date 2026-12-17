import type { FastifyInstance } from 'fastify';
import { and, desc, eq, ilike, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { usernameSchema } from '@auth-template/shared';
import {
  users,
  userEmails,
  subscriptions,
  payments,
  plans,
  referralAttributions,
  creditLedger,
  referralProgramConfig,
} from '../../db/schema/index';
import { parse } from '../../lib/validate';

// Route params reach the DB as uuids; without this a malformed :id surfaces as a
// Postgres cast error (a 500 leaking driver detail) instead of a clean 400.
const idParamSchema = z.object({ id: z.string().uuid() });

/** Narrow a free-text search to an id only when it actually is a uuid. */
function uuidOrNull(value: string): string | null {
  return z.string().uuid().safeParse(value).success ? value : null;
}
// Uniform paged-list contract: page >= 1, pageSize 1..100, optional search.
const pagedQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
const auditLogQuerySchema = z.object({
  action: z.string().trim().max(120).optional(),
  targetId: z.string().trim().max(120).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
const broadcastListQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(200).default(50),
});
const reasonSchema = z.object({ reason: z.string().min(1).max(500) });
const refundSchema = z.object({
  reason: z.string().max(500).optional(),
  amountCents: z.number().int().positive().optional(),
});
const planCodeSchema = z.object({ planCode: z.enum(['free', 'pro', 'business']) });
const creditSchema = z.object({ amountCents: z.number().int().positive(), reason: z.string().min(1) });
// planCode omitted -> server derives: current paid plan, else first paid tier.
const compCreditSchema = creditSchema.extend({ planCode: z.enum(['pro', 'business']).optional() });
// Same charset rule as self-serve rename — an admin shouldn't be able to mint a
// username the public validator would reject.
const editSchema = z.object({ username: usernameSchema.optional() });
const compSchema = z.object({
  until: z.string().datetime(),
  planCode: z.enum(['pro', 'business']).optional(),
  reason: z.string().trim().max(200).optional(),
});
const actionReasonSchema = z.object({ reason: z.string().trim().max(200).optional() });
const maintenanceSchema = z.object({
  enabled: z.boolean(),
  message: z.string().max(500).optional(),
});
const broadcastSchema = z.object({
  subject: z.string().min(1).max(200),
  bodyText: z.string().min(1).max(20_000),
  sendAt: z.string().datetime({ offset: true }),
});
const retentionSchema = z.object({
  sessionRetentionDays: z.number().int().min(1).max(3650).optional(),
  tokenRetentionDays: z.number().int().min(1).max(3650).optional(),
  webhookRetentionDays: z.number().int().min(1).max(3650).optional(),
});
const configSchema = z.object({
  qualifyingPlanIds: z.array(z.string().uuid()).optional(),
  creditAmountCents: z.number().int().nonnegative().optional(),
  holdDays: z.number().int().nonnegative().optional(),
  perUserCap: z.number().int().nonnegative().nullable().optional(),
  globalCap: z.number().int().nonnegative().nullable().optional(),
  creditExpiryDays: z.number().int().nonnegative().nullable().optional(),
  stackingAllowed: z.boolean().optional(),
  refereeRewardCents: z.number().int().nonnegative().optional(),
  perkDaysPerCredit: z.number().int().nonnegative().optional(),
  perkPlanCode: z.enum(['free', 'pro', 'business']).optional(),
});

/**
 * Admin management routes: every state mutation delegates to admin.service (the
 * same function the CLI calls). Read views are UI-only (no mutation, no CLI
 * parity required). All routes require the full admin gate (role + password +
 * strong MFA).
 */
export async function registerAdminManagementRoutes(app: FastifyInstance): Promise<void> {
  const admin = () => app.services.admin;

  // --- Users ---------------------------------------------------------------
  app.get('/users', async (req, reply) => {
    await app.requireAdmin(req);
    const { q, page, pageSize } = parse(pagedQuerySchema, req.query);
    const search = q?.trim();
    const emailJoin = and(eq(userEmails.userId, users.id), eq(userEmails.isPrimary, true));
    // Search on the primary email needs the join; without a search the LEFT
    // JOIN only enriches the row with `email`.
    const where = search
      ? or(ilike(users.username, `%${search}%`), ilike(userEmails.email, `%${search}%`))
      : undefined;
    const [items, countRows] = await Promise.all([
      app.db
        .select({
          id: users.id,
          username: users.username,
          email: userEmails.email,
          role: users.role,
          status: users.status,
          createdAt: users.createdAt,
        })
        .from(users)
        .leftJoin(userEmails, emailJoin)
        .where(where)
        .orderBy(desc(users.createdAt), desc(users.id))
        .limit(pageSize)
        .offset((page - 1) * pageSize),
      app.db
        .select({ total: sql<number>`count(*)::int` })
        .from(users)
        .leftJoin(userEmails, emailJoin)
        .where(where),
    ]);
    return reply.send({ items, total: countRows[0]?.total ?? 0, page, pageSize });
  });

  app.get('/users/:id', async (req, reply) => {
    await app.requireAdmin(req);
    const { id } = parse(idParamSchema, req.params);
    const [u] = await app.db.select().from(users).where(eq(users.id, id)).limit(1);
    if (!u) return reply.code(404).send({ error: 'not_found', message: 'User not found' });
    const emails = await app.db.select().from(userEmails).where(eq(userEmails.userId, id));
    const subs = await app.db.select().from(subscriptions).where(eq(subscriptions.userId, id));
    const pays = await app.db.select().from(payments).where(eq(payments.userId, id));
    const credits = await app.db.select().from(creditLedger).where(eq(creditLedger.userId, id));
    return reply.send({
      user: { id: u.id, username: u.username, role: u.role, status: u.status, mustChangePassword: u.mustChangePassword },
      emails,
      subscriptions: subs,
      payments: pays,
      credits,
    });
  });

  const userAction = (
    path: string,
    fn: (actorId: string, userId: string, body: unknown) => Promise<unknown>
  ) =>
    app.post(`/users/:id/${path}`, async (req, reply) => {
      const auth = await app.requireAdmin(req);
      const { id } = parse(idParamSchema, req.params);
      const result = await fn(auth.user.id, id, req.body);
      return reply.send({ ok: true, result: result ?? null });
    });

  userAction('disable', (a, u) => admin().disableUser(a, u));
  userAction('enable', (a, u) => admin().enableUser(a, u));
  userAction('force-password-reset', (a, u) => admin().forcePasswordReset(a, u));
  userAction('reset-mfa', (a, u) => admin().resetMfa(a, u));
  userAction('force-logout', (a, u) => admin().forceLogout(a, u));
  userAction('promote', (a, u) => admin().promoteAdmin(a, u));
  userAction('demote', (a, u) => admin().demoteAdmin(a, u));
  userAction('edit', (a, u, body) => admin().editUser(a, u, parse(editSchema, body)));
  userAction('regenerate-referral-code', (a, u) => admin().regenerateReferralCode(a, u));

  app.post('/users/:id/credit/grant', async (req, reply) => {
    const auth = await app.requireAdmin(req);
    const { id } = parse(idParamSchema, req.params);
    const body = parse(creditSchema, req.body);
    await admin().grantCredit(auth.user.id, id, body.amountCents, body.reason);
    return reply.send({ ok: true });
  });

  app.post('/users/:id/credit/revoke', async (req, reply) => {
    const auth = await app.requireAdmin(req);
    const { id } = parse(idParamSchema, req.params);
    const body = parse(creditSchema, req.body);
    await admin().revokeCredit(auth.user.id, id, body.amountCents, body.reason);
    return reply.send({ ok: true });
  });

  app.post('/users/:id/credit/comp-grant', async (req, reply) => {
    const auth = await app.requireAdmin(req);
    const { id } = parse(idParamSchema, req.params);
    const body = parse(compCreditSchema, req.body);
    await admin().compCreditGrant(auth.user.id, id, body.amountCents, body.planCode, body.reason);
    return reply.send({ ok: true });
  });

  app.post('/users/:id/credit/comp-revoke', async (req, reply) => {
    const auth = await app.requireAdmin(req);
    const { id } = parse(idParamSchema, req.params);
    const body = parse(creditSchema, req.body);
    await admin().compCreditRevoke(auth.user.id, id, body.amountCents, body.reason);
    return reply.send({ ok: true });
  });

  // --- Subscriptions -------------------------------------------------------
  app.post('/users/:id/subscription/change-tier', async (req, reply) => {
    const auth = await app.requireAdmin(req);
    const { id } = parse(idParamSchema, req.params);
    const body = parse(planCodeSchema, req.body);
    await admin().changeSubscriptionTier(auth.user.id, id, body.planCode);
    return reply.send({ ok: true });
  });
  userAction('subscription/pause', (a, u) => admin().pauseSubscription(a, u));
  app.post('/users/:id/subscription/cancel', async (req, reply) => {
    const auth = await app.requireAdmin(req);
    const { id } = parse(idParamSchema, req.params);
    const body = parse(actionReasonSchema, req.body ?? {});
    await admin().cancelSubscription(auth.user.id, id, body.reason);
    return reply.send({ ok: true });
  });
  userAction('subscription/reactivate', (a, u) => admin().reactivateSubscription(a, u));
  app.post('/users/:id/subscription/comp', async (req, reply) => {
    const auth = await app.requireAdmin(req);
    const { id } = parse(idParamSchema, req.params);
    const body = parse(compSchema, req.body);
    await admin().compSubscription(auth.user.id, id, new Date(body.until), body.planCode ?? 'pro', body.reason);
    return reply.send({ ok: true });
  });

  // --- Payments ------------------------------------------------------------
  app.get('/payments', async (req, reply) => {
    await app.requireAdmin(req);
    const { q, page, pageSize } = parse(pagedQuerySchema, req.query);
    const search = q?.trim();
    const filters: SQL[] = [];
    if (search) {
      const conds: SQL[] = [
        ilike(payments.status, `%${search}%`),
        ilike(payments.stripeInvoiceId, `%${search}%`),
      ];
      // Only userId exists as a searchable id column on payments.
      const asUser = uuidOrNull(search);
      if (asUser) conds.push(eq(payments.userId, asUser));
      filters.push(or(...conds)!);
    }
    const where = filters.length ? and(...filters) : undefined;
    const [items, countRows] = await Promise.all([
      app.db
        .select()
        .from(payments)
        .where(where)
        .orderBy(desc(payments.createdAt), desc(payments.id))
        .limit(pageSize)
        .offset((page - 1) * pageSize),
      app.db.select({ total: sql<number>`count(*)::int` }).from(payments).where(where),
    ]);
    return reply.send({ items, total: countRows[0]?.total ?? 0, page, pageSize });
  });
  app.post('/payments/:id/retry', async (req, reply) => {
    const auth = await app.requireAdmin(req);
    const { id } = parse(idParamSchema, req.params);
    await admin().retryPayment(auth.user.id, id);
    return reply.send({ ok: true });
  });
  app.post('/payments/:id/refund', async (req, reply) => {
    const auth = await app.requireAdmin(req);
    const { id } = parse(idParamSchema, req.params);
    const body = parse(refundSchema, req.body ?? {});
    await admin().refundPayment(auth.user.id, id, body.reason, body.amountCents);
    return reply.send({ ok: true });
  });

  // --- Referrals -----------------------------------------------------------
  app.get('/referrals', async (req, reply) => {
    await app.requireAdmin(req);
    const { q, page, pageSize } = parse(pagedQuerySchema, req.query);
    const search = q?.trim();
    const where = search
      ? or(
          sql`${referralAttributions.referrerUserId}::text ilike ${`%${search}%`}`,
          sql`${referralAttributions.referredUserId}::text ilike ${`%${search}%`}`,
        )
      : undefined;
    const [items, countRows] = await Promise.all([
      app.db
        .select()
        .from(referralAttributions)
        .where(where)
        .orderBy(desc(referralAttributions.createdAt), desc(referralAttributions.id))
        .limit(pageSize)
        .offset((page - 1) * pageSize),
      app.db
        .select({ total: sql<number>`count(*)::int` })
        .from(referralAttributions)
        .where(where),
    ]);
    return reply.send({ items, total: countRows[0]?.total ?? 0, page, pageSize });
  });
  app.post('/referrals/:id/void', async (req, reply) => {
    const auth = await app.requireAdmin(req);
    const { id } = parse(idParamSchema, req.params);
    const body = parse(reasonSchema, req.body);
    await admin().voidAttribution(auth.user.id, id, body.reason);
    return reply.send({ ok: true });
  });

  // --- Credits (ledger view) ----------------------------------------------
  app.get('/credits', async (req, reply) => {
    await app.requireAdmin(req);
    const { q, page, pageSize } = parse(pagedQuerySchema, req.query);
    const search = q?.trim();
    const filters: SQL[] = [];
    if (search) {
      const conds: SQL[] = [ilike(creditLedger.reason, `%${search}%`)];
      const asUser = uuidOrNull(search);
      if (asUser) conds.push(eq(creditLedger.userId, asUser));
      filters.push(or(...conds)!);
    }
    const where = filters.length ? and(...filters) : undefined;
    const [items, countRows] = await Promise.all([
      app.db
        .select()
        .from(creditLedger)
        .where(where)
        .orderBy(desc(creditLedger.createdAt), desc(creditLedger.id))
        .limit(pageSize)
        .offset((page - 1) * pageSize),
      app.db.select({ total: sql<number>`count(*)::int` }).from(creditLedger).where(where),
    ]);
    return reply.send({ items, total: countRows[0]?.total ?? 0, page, pageSize });
  });

  // --- Program config ------------------------------------------------------
  app.get('/program-config', async (req, reply) => {
    await app.requireAdmin(req);
    const [row] = await app.db.select().from(referralProgramConfig).limit(1);
    return reply.send({ config: row ?? null });
  });
  app.put('/program-config', async (req, reply) => {
    const auth = await app.requireAdmin(req);
    const body = parse(configSchema, req.body);
    await admin().setProgramConfig(auth.user.id, body);
    return reply.send({ ok: true });
  });

  // --- Metrics (read-only) -------------------------------------------------
  app.get('/metrics', async (req, reply) => {
    await app.requireAdmin(req);
    const [{ userCount } = { userCount: 0 }] = await app.db
      .select({ userCount: sql<number>`count(*)::int` })
      .from(users)
      .where(sql`${users.status} <> 'deleted'`);
    const [{ activeSubs } = { activeSubs: 0 }] = await app.db
      .select({ activeSubs: sql<number>`count(*)::int` })
      .from(subscriptions)
      .where(sql`${subscriptions.status} in ('active','trialing','past_due')`);
    const [{ revenueCents } = { revenueCents: 0 }] = await app.db
      .select({ revenueCents: sql<number>`coalesce(sum(${payments.amountCents}),0)::int` })
      .from(payments)
      .where(eq(payments.status, 'paid'));
    const [{ pendingCredits } = { pendingCredits: 0 }] = await app.db
      .select({ pendingCredits: sql<number>`coalesce(sum(${creditLedger.amountCents}),0)::int` })
      .from(creditLedger)
      .where(eq(creditLedger.status, 'pending'));
    void plans;
    return reply.send({ metrics: { userCount, activeSubs, revenueCents, pendingCredits } });
  });

  // --- Audit log (read-only) ----------------------------------------------
  app.get('/audit-log', async (req, reply) => {
    await app.requireAdmin(req);
    // Coerce and bound the page window here; `Number('abc')` is NaN and
    // `Math.min(NaN, 100)` downstream silently stops capping.
    const { action, targetId, page, pageSize } = parse(auditLogQuerySchema, req.query);
    const { items, total } = await app.services.audit.listPaged({
      action,
      targetId,
      page,
      pageSize,
    });
    return reply.send({ items, total, page, pageSize });
  });

  // --- Maintenance mode ------------------------------------------------------
  app.get('/maintenance-mode', async (req, reply) => {
    await app.requireAdmin(req);
    const enabled = await app.services.settings.get('maintenance_mode');
    const message = await app.services.settings.get('maintenance_message');
    return reply.send({ enabled, message });
  });
  app.put('/maintenance-mode', async (req, reply) => {
    const auth = await app.requireAdmin(req);
    const body = parse(maintenanceSchema, req.body);
    await admin().setMaintenanceMode(auth.user.id, body.enabled, body.message);
    return reply.send({ ok: true });
  });

  // --- Retention -----------------------------------------------------------
  app.get('/retention', async (req, reply) => {
    await app.requireAdmin(req);
    const [sessionRetentionDays, tokenRetentionDays, webhookRetentionDays] = await Promise.all([
      app.services.settings.get('session_retention_days'),
      app.services.settings.get('token_retention_days'),
      app.services.settings.get('webhook_retention_days'),
    ]);
    return reply.send({ retention: { sessionRetentionDays, tokenRetentionDays, webhookRetentionDays } });
  });
  app.put('/retention', async (req, reply) => {
    const auth = await app.requireAdmin(req);
    const body = parse(retentionSchema, req.body);
    await admin().setRetentionPolicy(auth.user.id, body);
    return reply.send({ ok: true });
  });

  // --- Broadcast email ---------------------------------------------------
  app.post('/broadcast', { config: { rateLimit: { max: 5, timeWindow: 60_000 } } }, async (req, reply) => {
    const auth = await app.requireAdmin(req);
    const body = parse(broadcastSchema, req.body);
    const result = await admin().scheduleBroadcast(auth.user.id, body);
    // Explicit JSON so this object is never treated as an HTML response.
    return reply.type('application/json').send(result);
  });
  app.get('/broadcasts', async (req, reply) => {
    await app.requireAdmin(req);
    const { limit } = parse(broadcastListQuerySchema, req.query);
    const items = await admin().listBroadcasts(limit);
    return reply.send({ items });
  });
  app.post('/broadcasts/:id/cancel', async (req, reply) => {
    const auth = await app.requireAdmin(req);
    const { id } = parse(idParamSchema, req.params);
    await admin().cancelBroadcast(auth.user.id, id);
    return reply.send({ ok: true });
  });
  app.get('/broadcast/audience', async (req, reply) => {
    await app.requireAdmin(req);
    const count = await admin().broadcastAudienceCount();
    return reply.send({ count });
  });
}
