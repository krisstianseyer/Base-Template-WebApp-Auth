import { reactive } from 'vue';
import type { CreditBalance, PublicUser } from '@auth-template/shared';
import { api, isUnauthorized } from '../lib/api';

/** The one signed-in user object the whole SPA reads. */
export const session = reactive({
  user: null as PublicUser | null,
  balance: null as CreditBalance | null,
  ready: false,
});

export async function refreshSession(): Promise<void> {
  try {
    const { user } = await api.get<{ user: PublicUser | null }>('/auth/me');
    session.user = user;
    if (user) void refreshBalance();
  } catch (error) {
    if (isUnauthorized(error)) session.user = null;
    else throw error;
  } finally {
    session.ready = true;
  }
}

export async function refreshBalance(): Promise<void> {
  if (!session.user) return;
  try {
    const { balance } = await api.get<{ balance: CreditBalance }>('/referrals/balance');
    session.balance = balance;
  } catch {
    session.balance = null;
  }
}

export function setUser(user: PublicUser | null): void {
  session.user = user;
  if (!user) session.balance = null;
}

export async function signOut(): Promise<void> {
  await api.post('/auth/logout').catch(() => {});
  setUser(null);
}

export function isUnverified(): boolean {
  return !!session.user && !session.user.primaryEmailVerified;
}
