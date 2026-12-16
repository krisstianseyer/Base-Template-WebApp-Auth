<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRouter } from 'vue-router';
import { startRegistration } from '@simplewebauthn/browser';
import {
  ACCENT_PRESETS,
  FONT_FAMILY_PRESETS,
  useAsync,
  usePreferences,
} from '@auth-template/shared/vue';
import type { EmailEntry, MfaStatus, SessionEntry } from '@auth-template/shared';
import { api, ApiFailure, errorMessage } from '../../lib/api';
import { formatDate, formatRelative } from '../../lib/format';
import { needsPassword, needsStepUp } from '../../lib/step-up';
import { refreshSession, session, setUser } from '../../stores/session';
import StepUpDialog from '../../components/StepUpDialog.vue';

const router = useRouter();
const {
  prefs,
  setTheme,
  setAccent,
  setFontFamily,
  setFontSize,
  zoomIn,
  zoomOut,
  resetZoom,
} = usePreferences();

const mfa = useAsync(() => api.get<MfaStatus>('/account/mfa'));
const emails = useAsync(() => api.get<{ emails: EmailEntry[] }>('/account/emails'));
const sessions = useAsync(() => api.get<{ sessions: SessionEntry[] }>('/account/sessions'));

const error = ref('');
const notice = ref('');
const busy = ref(false);

const username = ref(session.user?.username ?? '');
const newEmail = ref('');
const currentPassword = ref('');
const newPassword = ref('');
const deleteConfirm = ref('');

const totp = ref<{ secret: string; otpauthUri: string } | null>(null);
const totpCode = ref('');
const recoveryCodes = ref<string[]>([]);

// --- step-up retry plumbing -------------------------------------------------
const stepUpOpen = ref(false);
let pending: ((extra: { password?: string }) => Promise<void>) | null = null;

async function perform(fn: (extra: { password?: string }) => Promise<void>): Promise<void> {
  error.value = '';
  notice.value = '';
  busy.value = true;
  try {
    await fn({});
  } catch (e) {
    if (needsStepUp(e) || needsPassword(e)) {
      await new Promise<void>((resolve, reject) => {
        pending = async (extra) => {
          try {
            await fn(extra);
            resolve();
          } catch (err) {
            reject(err);
          }
        };
        stepUpOpen.value = true;
      }).catch((err) => {
        if (err instanceof ApiFailure && err.code !== 'step_up_required') error.value = errorMessage(err);
      });
    } else {
      error.value = errorMessage(e);
    }
  } finally {
    busy.value = false;
    pending = null;
  }
}

async function onVerified(extra: { password?: string }): Promise<void> {
  stepUpOpen.value = false;
  const fn = pending;
  pending = null;
  if (fn) await fn(extra);
}

// --- profile ---------------------------------------------------------------
async function saveUsername(): Promise<void> {
  const value = username.value.trim();
  if (!value || value === session.user?.username) return;
  await perform(async (extra) => {
    await api.post('/account/username', { username: value, ...extra });
    await refreshSession();
    notice.value = 'Username updated.';
  });
  if (session.user) username.value = session.user.username;
}

// --- emails ----------------------------------------------------------------
async function addEmail(): Promise<void> {
  if (!newEmail.value.trim()) return;
  const value = newEmail.value.trim();
  await perform(async (extra) => {
    await api.post('/account/emails', { email: value, ...extra });
    newEmail.value = '';
    notice.value = 'Verification sent to the new address.';
    await emails.run();
  });
}

async function removeEmail(entry: EmailEntry): Promise<void> {
  if (!window.confirm(`Remove ${entry.email}?`)) return;
  await perform(async (extra) => {
    await api.del(`/account/emails/${entry.id}`, { ...extra });
    notice.value = 'Email removed.';
    await emails.run();
    await refreshSession();
  });
}

async function makePrimary(entry: EmailEntry): Promise<void> {
  await perform(async (extra) => {
    await api.post(`/account/emails/${entry.id}/primary`, { ...extra });
    notice.value = 'Primary email updated.';
    await emails.run();
    await refreshSession();
  });
}

// --- password --------------------------------------------------------------
async function changePassword(): Promise<void> {
  if (newPassword.value.length < 12) {
    error.value = 'New password must be at least 12 characters.';
    return;
  }
  await perform(async () => {
    await api.post('/account/password', {
      currentPassword: currentPassword.value,
      newPassword: newPassword.value,
    });
    currentPassword.value = '';
    newPassword.value = '';
    notice.value = 'Password changed. Other sessions were signed out.';
    await sessions.run();
  });
}

// --- sessions --------------------------------------------------------------
async function revokeSession(entry: SessionEntry): Promise<void> {
  await api.del(`/account/sessions/${entry.id}`);
  await sessions.run();
}

// --- MFA -------------------------------------------------------------------
const mfaEnabled = computed(() => {
  const s = mfa.data.value;
  return !!s && (s.totpEnrolled || s.emailOtpEnrolled || s.webauthnCredentials.length > 0);
});

async function beginTotp(): Promise<void> {
  await perform(async () => {
    totp.value = await api.post<{ secret: string; otpauthUri: string }>('/account/mfa/totp/begin');
    totpCode.value = '';
  });
}

async function confirmTotp(): Promise<void> {
  await perform(async (extra) => {
    await api.post('/account/mfa/totp/confirm', { code: totpCode.value.trim(), ...extra });
    totp.value = null;
    totpCode.value = '';
    notice.value = 'Authenticator app enabled.';
    await mfa.run();
  });
}

async function disableTotp(): Promise<void> {
  if (!window.confirm('Remove the authenticator app?')) return;
  await perform(async (extra) => {
    await api.del('/account/mfa/totp', { ...extra });
    notice.value = 'Authenticator app removed.';
    await mfa.run();
  });
}

async function toggleEmailOtp(): Promise<void> {
  const enabled = mfa.data.value?.emailOtpEnrolled;
  await perform(async (extra) => {
    if (enabled) await api.del('/account/mfa/email-otp', { ...extra });
    else await api.post('/account/mfa/email-otp/enable', { ...extra });
    notice.value = enabled ? 'Email codes disabled.' : 'Email codes enabled.';
    await mfa.run();
  });
}

async function addPasskey(): Promise<void> {
  await perform(async () => {
    const options = await api.post<Record<string, unknown>>('/account/mfa/webauthn/options');
    const response = await startRegistration({
      optionsJSON: options as unknown as Parameters<typeof startRegistration>[0]['optionsJSON'],
    });
    await api.post('/account/mfa/webauthn/verify', {
      response,
      nickname: `Passkey ${new Date().toLocaleDateString()}`,
    });
    notice.value = 'Passkey added.';
    await mfa.run();
  });
}

async function removePasskey(id: string): Promise<void> {
  if (!window.confirm('Remove this passkey?')) return;
  await perform(async (extra) => {
    await api.del(`/account/mfa/webauthn/${id}`, { ...extra });
    await mfa.run();
  });
}

async function regenerateRecovery(): Promise<void> {
  await perform(async (extra) => {
    const result = await api.post<{ codes: string[] }>('/account/mfa/recovery/regenerate', {
      ...extra,
    });
    recoveryCodes.value = result.codes;
    notice.value = 'New recovery codes generated. Store them now.';
    await mfa.run();
  });
}

// --- deletion --------------------------------------------------------------
async function deleteAccount(): Promise<void> {
  if (deleteConfirm.value !== 'DELETE') {
    error.value = 'Type DELETE to confirm.';
    return;
  }
  await perform(async (extra) => {
    await api.post('/account/delete', { confirm: true, ...extra });
    setUser(null);
    await router.push('/');
  });
}

// --- appearance ------------------------------------------------------------
const themes = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'system', label: 'System' },
] as const;

function onFontFamilyChange(event: Event): void {
  setFontFamily((event.target as HTMLSelectElement).value);
}
</script>

<template>
  <div>
    <div class="app-page-head">
      <div class="titles">
        <div class="app-breadcrumb">Account / Settings</div>
        <h1 class="app-h1">Account</h1>
        <p class="app-sub">Identity, sign-in security, sessions and appearance.</p>
      </div>
    </div>

    <p v-if="notice" class="saved-note" role="status">{{ notice }}</p>
    <p v-if="error" class="form-error" role="alert">{{ error }}</p>

    <div class="account-grid">
      <div class="panel">
        <div class="panel-head"><span class="t">Profile</span></div>
        <form class="panel-body" @submit.prevent="saveUsername">
          <label class="field">
            <span class="label">Username</span>
            <input v-model="username" type="text" class="input" autocomplete="username" />
          </label>
          <label class="field">
            <span class="label">Primary email</span>
            <input :value="session.user?.primaryEmail ?? ''" type="email" class="input" disabled />
          </label>
          <p class="field-hint">
            {{ session.user?.primaryEmailVerified ? 'Verified' : 'Not verified yet' }} ·
            member since {{ formatDate(session.user?.createdAt) }}
          </p>
          <button class="btn btn-red" type="submit" :disabled="busy">Save changes</button>
        </form>
      </div>

      <div class="panel">
        <div class="panel-head">
          <span class="t">Email addresses</span>
          <span class="link">{{ emails.data.value?.emails.length ?? 0 }}</span>
        </div>
        <ul class="email-list">
          <li v-for="entry in emails.data.value?.emails ?? []" :key="entry.id">
            <div>
              <div class="device">
                {{ entry.email }}
                <span v-if="entry.isPrimary" class="type-pill credit">Primary</span>
                <span v-else-if="entry.isVerified" class="type-pill">Verified</span>
                <span v-else class="type-pill debit">Unverified</span>
              </div>
            </div>
            <div class="email-actions">
              <button v-if="!entry.isPrimary" type="button" class="link" @click="makePrimary(entry)">
                Make primary
              </button>
              <button v-if="!entry.isPrimary" type="button" class="link" @click="removeEmail(entry)">
                Remove
              </button>
            </div>
          </li>
        </ul>
        <form class="panel-body" @submit.prevent="addEmail">
          <label class="field">
            <span class="label">Add an email</span>
            <input v-model="newEmail" type="email" class="input" placeholder="backup@example.com" />
          </label>
          <button class="btn btn-ghost" type="submit" :disabled="busy">Add address</button>
        </form>
      </div>

      <div class="panel">
        <div class="panel-head"><span class="t">Password</span></div>
        <form class="panel-body" @submit.prevent="changePassword">
          <label class="field">
            <span class="label">Current password</span>
            <input v-model="currentPassword" type="password" class="input" autocomplete="current-password" />
          </label>
          <label class="field">
            <span class="label">New password</span>
            <input v-model="newPassword" type="password" class="input" autocomplete="new-password" />
            <span class="field-hint">At least 12 characters. Signs out other sessions.</span>
          </label>
          <button class="btn btn-red" type="submit" :disabled="busy">Change password</button>
        </form>
      </div>

      <div class="panel">
        <div class="panel-head">
          <span class="t">Two-step sign-in</span>
          <span class="type-pill" :class="mfaEnabled ? 'credit' : 'debit'">
            {{ mfaEnabled ? 'On' : 'Off' }}
          </span>
        </div>
        <div class="panel-body">
          <div class="mfa-row">
            <div>
              <strong>Authenticator app</strong>
              <p class="field-hint">Time-based codes from any TOTP app.</p>
            </div>
            <button
              v-if="mfa.data.value?.totpEnrolled"
              class="btn btn-ghost"
              type="button"
              :disabled="busy"
              @click="disableTotp"
            >
              Turn off
            </button>
            <button v-else class="btn btn-ghost" type="button" :disabled="busy" @click="beginTotp">
              Set up
            </button>
          </div>

          <div v-if="totp" class="totp-setup">
            <p class="panel-copy">Add this key to your authenticator, then enter the code.</p>
            <code class="secret">{{ totp.secret }}</code>
            <label class="field">
              <span class="label">Six-digit code</span>
              <input v-model="totpCode" class="input" inputmode="numeric" maxlength="6" />
            </label>
            <button class="btn btn-red" type="button" :disabled="busy" @click="confirmTotp">
              Confirm
            </button>
          </div>

          <div class="mfa-row">
            <div>
              <strong>Email codes</strong>
              <p class="field-hint">A one-time code sent to your primary address.</p>
            </div>
            <button
              class="btn btn-ghost"
              type="button"
              :disabled="busy || !session.user?.primaryEmailVerified"
              @click="toggleEmailOtp"
            >
              {{ mfa.data.value?.emailOtpEnrolled ? 'Turn off' : 'Enable' }}
            </button>
          </div>

          <div class="mfa-row">
            <div>
              <strong>Passkeys</strong>
              <p class="field-hint">
                {{ mfa.data.value?.webauthnCredentials.length ?? 0 }} registered
              </p>
            </div>
            <button class="btn btn-ghost" type="button" :disabled="busy" @click="addPasskey">
              Add passkey
            </button>
          </div>
          <ul v-if="(mfa.data.value?.webauthnCredentials.length ?? 0) > 0" class="email-list">
            <li v-for="cred in mfa.data.value?.webauthnCredentials ?? []" :key="cred.id">
              <span>{{ cred.nickname ?? cred.id.slice(0, 8) }}</span>
              <button type="button" class="link" @click="removePasskey(cred.id)">Remove</button>
            </li>
          </ul>

          <div class="mfa-row">
            <div>
              <strong>Recovery codes</strong>
              <p class="field-hint">{{ mfa.data.value?.recoveryCodesRemaining ?? 0 }} remaining</p>
            </div>
            <button class="btn btn-ghost" type="button" :disabled="busy" @click="regenerateRecovery">
              Regenerate
            </button>
          </div>
          <ul v-if="recoveryCodes.length" class="recovery-list">
            <li v-for="code in recoveryCodes" :key="code">{{ code }}</li>
          </ul>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head"><span class="t">Appearance</span></div>
        <div class="panel-body">
          <div class="pref-row">
            <span class="label">Theme</span>
            <div class="segmented" role="group" aria-label="Theme">
              <button
                v-for="theme in themes"
                :key="theme.value"
                type="button"
                class="chip"
                :class="{ 'is-current': prefs.theme === theme.value }"
                :aria-pressed="prefs.theme === theme.value"
                @click="setTheme(theme.value)"
              >
                {{ theme.label }}
              </button>
            </div>
          </div>
          <div class="pref-row">
            <span class="label">Accent</span>
            <div class="swatches">
              <button
                v-for="preset in ACCENT_PRESETS"
                :key="preset.value"
                type="button"
                class="swatch"
                :class="{ 'is-current': prefs.accent === preset.value }"
                :style="{ background: preset.value }"
                :aria-label="preset.name"
                :aria-pressed="prefs.accent === preset.value"
                @click="setAccent(preset.value)"
              />
            </div>
          </div>
          <div class="pref-row">
            <label class="label" for="font-family">Font family</label>
            <select
              id="font-family"
              class="input"
              :value="prefs.fontFamily"
              @change="onFontFamilyChange"
            >
              <option v-for="font in FONT_FAMILY_PRESETS" :key="font.value" :value="font.value">
                {{ font.name }}
              </option>
            </select>
          </div>
          <div class="pref-row">
            <span class="label">Font size</span>
            <div class="zoom-row">
              <button
                class="btn btn-ghost"
                type="button"
                aria-label="Decrease font size"
                @click="setFontSize(prefs.fontSize - 1)"
              >
                −
              </button>
              <span class="zoom-value" aria-live="polite">{{ prefs.fontSize }}px</span>
              <button
                class="btn btn-ghost"
                type="button"
                aria-label="Increase font size"
                @click="setFontSize(prefs.fontSize + 1)"
              >
                +
              </button>
              <button class="btn btn-ghost" type="button" @click="setFontSize(16)">Reset</button>
            </div>
          </div>
          <div class="pref-row">
            <span class="label">Zoom</span>
            <div class="zoom-row">
              <button class="btn btn-ghost" type="button" aria-label="Zoom out" @click="zoomOut">−</button>
              <span class="zoom-value">{{ Math.round(prefs.zoom * 100) }}%</span>
              <button class="btn btn-ghost" type="button" aria-label="Zoom in" @click="zoomIn">+</button>
              <button class="btn btn-ghost" type="button" @click="resetZoom">Reset</button>
            </div>
          </div>
          <p class="field-hint">Hold Ctrl and scroll to zoom anywhere in the app.</p>
        </div>
      </div>
    </div>

    <div class="panel" style="margin-top: 8px">
      <div class="panel-head">
        <span class="t">Where you're signed in</span>
        <span class="link">{{ sessions.data.value?.sessions.length ?? 0 }} sessions</span>
      </div>
      <ul class="session-list">
        <li v-for="entry in sessions.data.value?.sessions ?? []" :key="entry.id">
          <div>
            <div class="device">
              {{ entry.userAgent?.slice(0, 60) ?? 'Unknown device' }}
              <span v-if="entry.current" class="type-pill credit">This one</span>
            </div>
            <div class="meta">
              {{ entry.ip ?? 'IP hidden' }} · last seen {{ formatRelative(entry.lastSeenAt) }}
            </div>
          </div>
          <button v-if="!entry.current" type="button" class="link" @click="revokeSession(entry)">
            Sign out
          </button>
        </li>
      </ul>
    </div>

    <div class="panel danger-band" style="margin-top: 8px">
      <div class="panel-head"><span class="t">Delete account</span></div>
      <div class="panel-body">
        <p class="panel-copy">
          Cancels any active subscription at the end of the period, removes personal data, and signs
          you out. This cannot be undone.
        </p>
        <label class="field">
          <span class="label">Type DELETE to confirm</span>
          <input v-model="deleteConfirm" class="input" />
        </label>
        <button class="btn danger-btn" type="button" :disabled="busy" @click="deleteAccount">
          Delete account
        </button>
      </div>
    </div>

    <StepUpDialog
      :open="stepUpOpen"
      :status="mfa.data.value"
      @close="stepUpOpen = false"
      @verified="onVerified"
    />
  </div>
</template>

<style scoped>
.email-list,
.recovery-list {
  list-style: none;
  margin: 0;
  padding: 0;
}
.email-list li {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 16px;
  border-bottom: 1px solid var(--border);
  font-size: calc(14px * var(--text-scale, 1));
}
.email-list li:last-child {
  border-bottom: 0;
}
.email-actions {
  display: flex;
  gap: 12px;
}
.mfa-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 12px 0;
  border-bottom: 1px solid var(--border);
  font-size: calc(14px * var(--text-scale, 1));
}
.mfa-row:last-of-type {
  border-bottom: 0;
}
.totp-setup {
  padding: 12px 0;
}
.secret {
  display: block;
  padding: 10px;
  margin: 8px 0 12px;
  border: 1px dashed var(--border-strong, var(--border));
  font-family: var(--mono);
  font-size: calc(13px * var(--text-scale, 1));
  word-break: break-all;
}
.recovery-list {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
  margin: 8px 0 16px;
  font-family: var(--mono);
  font-size: calc(13px * var(--text-scale, 1));
}
.pref-row {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 10px 0;
  border-bottom: 1px solid var(--border);
}
.pref-row:last-of-type {
  border-bottom: 0;
}
.pref-row .label {
  margin: 0;
  min-width: 64px;
}
.segmented,
.swatches,
.zoom-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.swatch {
  width: 28px;
  height: 28px;
  border-radius: 50%;
  border: 2px solid transparent;
}
.swatch.is-current {
  border-color: var(--fg);
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.zoom-value {
  font-family: var(--mono);
  font-size: calc(13px * var(--text-scale, 1));
  min-width: 48px;
  text-align: center;
}
.danger-band {
  border-color: var(--down, #ff6b60);
}
.danger-btn {
  background: transparent;
  border: 1px solid var(--down, #ff6b60);
  color: var(--down, #ff6b60);
}
.danger-btn:hover {
  background: var(--down, #ff6b60);
  color: #ffffff;
}
</style>
