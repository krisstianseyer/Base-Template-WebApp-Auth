/**
 * API response/request shapes shared between server and clients.
 * These are hand-written contracts, not generated, to keep the boundary explicit.
 */

export type Role = 'user' | 'admin';
export type UserStatus = 'active' | 'disabled' | 'deleted';
export type MfaType = 'totp' | 'webauthn' | 'email_otp';
export type PlanCode = 'free' | 'pro' | 'business';

export interface PublicUser {
  id: string;
  username: string;
  role: Role;
  primaryEmail: string | null;
  primaryEmailVerified: boolean;
  createdAt: string;
}

export interface EmailEntry {
  id: string;
  email: string;
  isPrimary: boolean;
  isVerified: boolean;
  verifiedAt: string | null;
}

export interface SessionEntry {
  id: string;
  ip: string | null;
  userAgent: string | null;
  lastSeenAt: string;
  createdAt: string;
  current: boolean;
}

export interface MfaStatus {
  totpEnrolled: boolean;
  emailOtpEnrolled: boolean;
  webauthnCredentials: { id: string; nickname: string | null; lastUsedAt: string | null }[];
  recoveryCodesRemaining: number;
}

export interface MfaChallengeState {
  pending: true;
  methods: MfaType[];
}

export interface PlanSummary {
  code: PlanCode;
  name: string;
  priceId: string | null;
  /** Monthly price in cents; null for the free tier. */
  priceCents: number | null;
  features: Record<string, unknown>;
}

export interface CreditLedgerEntry {
  id: string;
  amountCents: number;
  currency: string;
  type: string;
  status: 'pending' | 'payable' | 'paid' | 'voided';
  holdUntil: string | null;
  expiresAt: string | null;
  reason: string | null;
  createdAt: string;
}

export interface SubscriptionSummary {
  planCode: PlanCode;
  status: string;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  compedUntil: string | null;
  source?: 'stripe' | 'admin_comp' | 'credit_comp' | 'perk';
}

export interface CreditBalance {
  pendingCents: number;
  payableCents: number;
  paidCents: number;
  currency: string;
}

export interface ReferralProgram {
  creditAmountCents: number;
  holdDays: number;
  creditExpiryDays: number | null;
  perUserCap: number | null;
  globalCap: number | null;
  stackingAllowed: boolean;
  refereeRewardCents: number;
  perkDaysPerCredit: number;
  perkPlanCode: PlanCode;
  currency: string;
}

export interface ReferralAttributionSummary {
  id: string;
  referrerUserId: string;
  referredUserId: string;
  status: 'pending' | 'qualified' | 'credited' | 'voided';
  signedUpAt: string | null;
  createdAt: string;
}

export interface ReferralSummary {
  code: string | null;
  shareUrl: string | null;
  attributions: ReferralAttributionSummary[];
  program?: ReferralProgram;
  perk?: { daysPerCredit: number; planCode: PlanCode };
}

/** Uniform envelope for every paged admin list endpoint. */
export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface AdminUserRow {
  id: string;
  username: string;
  email: string | null;
  role: Role;
  status: UserStatus;
  createdAt: string;
}

export interface AdminBroadcast {
  id: string;
  subject: string;
  status: 'scheduled' | 'sending' | 'sent' | 'cancelled' | 'failed';
  sendAt: string;
  createdAt: string;
  sentAt: string | null;
  cancelledAt: string | null;
  recipientCount: number | null;
  createdByUsername: string | null;
}

export interface ApiError {
  error: string;
  message: string;
  details?: unknown;
}

export interface HealthResponse {
  status: 'ok' | 'degraded';
  db: 'up' | 'down';
  time: string;
}
