import { describe, expect, it } from 'vitest';
import { renderEmail, esc } from '../../src/emails/renderer';

// A username can't currently contain these — `usernameSchema` is
// `^[a-zA-Z0-9][a-zA-Z0-9_-]*$`. That regex is the kind of thing a fork of this
// template loosens on day one (spaces, unicode display names), and every
// notification email would start interpolating the result straight into HTML.
// Escaping is what keeps that a cosmetic change instead of a mail-borne XSS /
// phishing primitive, so it gets a test rather than a comment.
const HOSTILE = '<script>alert(1)</script>';

describe('email HTML escaping', () => {
  it('escapes attacker-controlled fields in every template that renders one', () => {
    const cases: { name: Parameters<typeof renderEmail>[0]; data: Record<string, unknown> }[] = [
      { name: 'welcome', data: { username: HOSTILE } },
      { name: 'verification', data: { username: HOSTILE, url: 'https://x.test/v' } },
      { name: 'password-reset', data: { username: HOSTILE, url: 'https://x.test/r' } },
      { name: 'password-changed', data: { username: HOSTILE } },
      { name: 'account-deleted', data: { username: HOSTILE } },
      { name: 'recovery-code-used', data: { username: HOSTILE, remaining: 3 } },
      { name: 'primary-email-changed', data: { username: HOSTILE, newEmail: HOSTILE } },
      { name: 'username-changed', data: { oldUsername: HOSTILE, newUsername: HOSTILE } },
      { name: 'new-email-added', data: { email: HOSTILE, url: 'https://x.test/c' } },
      { name: 'subscription-welcome', data: { username: HOSTILE, planName: 'pro' } },
      { name: 'credit-applied', data: { username: HOSTILE, amount: '$5.00' } },
      { name: 'credit-available', data: { username: HOSTILE, amount: '$5.00' } },
      { name: 'comp-ended', data: { username: HOSTILE, planName: 'pro', upgradeUrl: 'https://x.test/p' } },
      {
        name: 'comp-ending',
        data: { username: HOSTILE, planName: 'pro', endsOn: '2026-01-01', upgradeUrl: 'https://x.test/p' },
      },
    ];

    for (const c of cases) {
      const { html } = renderEmail(c.name, c.data as never);
      expect(html, c.name).not.toContain('<script>');
      expect(html, c.name).toContain(esc(HOSTILE));
    }
  });

  it('escapes an admin-authored broadcast body', () => {
    const { html } = renderEmail('broadcast', { subject: HOSTILE, bodyText: HOSTILE });
    expect(html).not.toContain('<script>');
  });
});
