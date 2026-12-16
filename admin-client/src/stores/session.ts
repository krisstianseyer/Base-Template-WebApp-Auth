import { reactive } from 'vue';
import { api, ApiFailure } from '../lib/api';

export interface AdminStatus {
  username: string;
  mustChangePassword: boolean;
  mfaEnrolled: boolean;
}

export const session = reactive({
  status: null as AdminStatus | null,
  ready: false,
});

export async function refreshSession(): Promise<void> {
  try {
    session.status = await api.get<AdminStatus>('/auth/status');
  } catch (e) {
    if (e instanceof ApiFailure && (e.status === 401 || e.status === 403)) session.status = null;
    else throw e;
  } finally {
    session.ready = true;
  }
}

export function clearSession(): void {
  session.status = null;
}
