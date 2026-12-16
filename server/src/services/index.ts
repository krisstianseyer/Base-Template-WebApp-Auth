import type { FastifyBaseLogger } from 'fastify';
import type { Transporter } from 'nodemailer';
import type { AppConfig } from '../config';
import type { Database } from '../db/client';
import { createAuditService } from './audit.service';
import { createSettingsService } from './settings.service';
import { createRetentionService } from './retention.service';
import { createSessionService } from './session.service';
import { createEmailService } from './email.service';
import { createAuthService } from './auth.service';
import { createMfaService } from './mfa.service';
import { createUserService } from './user.service';
import { createBillingService } from './billing.service';
import { createReferralService } from './referral.service';
import { createCreditService } from './credit.service';
import { createAdminService } from './admin.service';
import { createStripe, type Stripe } from '../lib/stripe';

export interface ServiceContext {
  db: Database;
  config: AppConfig;
  log: FastifyBaseLogger;
  /** Test hook: inject a capturing SMTP transport. */
  emailTransport?: Transporter;
  /** Test hook: inject a fake Stripe client. */
  stripe?: Stripe;
}

/**
 * Central service container. Every piece of business logic lives here and is
 * shared by HTTP routes AND the admin CLI so the two can never diverge.
 */
export function buildServices(ctx: ServiceContext) {
  const { db, config, log } = ctx;

  const audit = createAuditService(db);
  const settings = createSettingsService(db);
  const retention = createRetentionService({ db, settings });
  const session = createSessionService(db);
  const email = createEmailService({ config, log, transport: ctx.emailTransport });
  const mfa = createMfaService({ db, config, email, audit });
  const auth = createAuthService({ db, config, email, audit, session, settings, log });
  // Bridge: login uses real enrollment state without a construction-time cycle.
  auth.enrolledMfaMethods = mfa.enrolledMethods;
  const stripe = ctx.stripe ?? createStripe(config);
  const user = createUserService({ db, config, stripe, email, audit, session, settings, auth, log });
  const billing = createBillingService({ db, config, stripe, email, audit });
  const referral = createReferralService({ db, config, email, audit });
  const credit = createCreditService({ db, config, stripe, email, audit, billing });
  const admin = createAdminService({ db, config, stripe, audit, session, billing, referral, credit, settings });

  // Bridges: keep referral/credit coupling out of construction cycles by wiring
  // the swappable hooks after every service exists.
  auth.onUserRegistered = (userId, code) => referral.attributeSignup(userId, code);
  billing.onQualifyingInvoice = (userId, planId) => referral.onQualifyingInvoice(userId, planId);
  billing.onVoidTrigger = (userId, reason) => referral.voidPendingForReferred(userId, reason);
  billing.onCheckoutStarted = (userId) => credit.applyPayable(userId);

  return {
    db,
    audit,
    settings,
    session,
    email,
    mfa,
    auth,
    user,
    billing,
    referral,
    credit,
    admin,
    stripe,
    retention,
  };
}

export type Services = ReturnType<typeof buildServices>;
