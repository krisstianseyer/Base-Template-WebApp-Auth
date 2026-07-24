/**
 * Minimal, dependency-free email renderer. Each template is a pair of pure
 * functions (html + text) producing a subject and bodies. Keeping templates as
 * TS functions means they are type-checked against their data and need no engine.
 */
import { verificationEmail } from './templates/verification';
import { passwordResetEmail } from './templates/password-reset';
import { passwordChangedEmail } from './templates/password-changed';
import { welcomeEmail } from './templates/welcome';
import { emailOtpEmail } from './templates/email-otp';
import { usernameChangedEmail } from './templates/username-changed';
import { newEmailAddedEmail } from './templates/new-email-added';
import { recoveryCodeUsedEmail } from './templates/recovery-code-used';
import { subscriptionReceiptEmail } from './templates/subscription-receipt';
import { paymentFailedEmail } from './templates/payment-failed';
import { subscriptionCancelledEmail } from './templates/subscription-cancelled';
import { referralEarnedEmail } from './templates/referral-earned';
import { primaryEmailChangedEmail } from './templates/primary-email-changed';
import { accountDeletedEmail } from './templates/account-deleted';
import { subscriptionWelcomeEmail } from './templates/subscription-welcome';
import { creditAppliedEmail } from './templates/credit-applied';
import { creditAvailableEmail } from './templates/credit-available';
import { compEndingEmail } from './templates/comp-ending';
import { compEndedEmail } from './templates/comp-ended';
import { broadcastEmail } from './templates/broadcast';

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export const TEMPLATES = {
  verification: verificationEmail,
  'password-reset': passwordResetEmail,
  'password-changed': passwordChangedEmail,
  welcome: welcomeEmail,
  'email-otp': emailOtpEmail,
  'username-changed': usernameChangedEmail,
  'new-email-added': newEmailAddedEmail,
  'recovery-code-used': recoveryCodeUsedEmail,
  'subscription-receipt': subscriptionReceiptEmail,
  'payment-failed': paymentFailedEmail,
  'subscription-cancelled': subscriptionCancelledEmail,
  'referral-earned': referralEarnedEmail,
  'primary-email-changed': primaryEmailChangedEmail,
  'account-deleted': accountDeletedEmail,
  'subscription-welcome': subscriptionWelcomeEmail,
  'credit-applied': creditAppliedEmail,
  'credit-available': creditAvailableEmail,
  'comp-ending': compEndingEmail,
  'comp-ended': compEndedEmail,
  broadcast: broadcastEmail,
} as const;

export type TemplateName = keyof typeof TEMPLATES;
export type TemplateData<N extends TemplateName> = Parameters<(typeof TEMPLATES)[N]>[0];

export function renderEmail<N extends TemplateName>(
  name: N,
  data: TemplateData<N>
): RenderedEmail {
  const fn = TEMPLATES[name] as (d: unknown) => RenderedEmail;
  return fn(data);
}

/**
 * Escapes a value for interpolation into email HTML. Usernames and emails are
 * already charset-constrained by `shared/validation`, so this is defence in
 * depth rather than a live hole — but the shell must not depend on that holding
 * forever.
 */
export function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Shared HTML shell so templates stay small and consistent. */
export function layout(title: string, bodyHtml: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>${esc(title)}</title></head>
<body style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f4f4f7;margin:0;padding:24px;color:#1a1a2e">
<div style="max-width:520px;margin:0 auto;background:#fff;border-radius:12px;padding:32px">
${bodyHtml}
<hr style="border:none;border-top:1px solid #eee;margin:24px 0">
<p style="font-size:12px;color:#888">Auth Template — this is an automated message.</p>
</div></body></html>`;
}

export function button(url: string, label: string): string {
  return `<p><a href="${esc(url)}" style="display:inline-block;background:#4f46e5;color:#fff;text-decoration:none;padding:12px 20px;border-radius:8px">${esc(label)}</a></p>
<p style="font-size:13px;color:#666">Or paste this link: <br>${esc(url)}</p>`;
}
