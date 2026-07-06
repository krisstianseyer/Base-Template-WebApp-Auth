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
  features: Record<string, unknown>;
}

export interface SubscriptionSummary {
  planCode: PlanCode;
  status: string;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  compedUntil: string | null;
}

export interface CreditBalance {
  pendingCents: number;
  payableCents: number;
  paidCents: number;
  currency: string;
}

export interface ReferralSummary {
  code: string | null;
  shareUrl: string | null;
  balance: CreditBalance;
  referrals: {
    id: string;
    status: string;
    signedUpAt: string | null;
    creditedCents: number | null;
  }[];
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
