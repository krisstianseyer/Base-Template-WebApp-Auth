import { esc, layout, type RenderedEmail } from '../renderer';

export function compEndedEmail(d: {
  username: string;
  planName: string;
  upgradeUrl: string;
}): RenderedEmail {
  return {
    subject: `Your complimentary ${d.planName} access has ended`,
    html: layout(
      'Complimentary access ended',
      `<h2>Hi ${esc(d.username)}</h2><p>Your complimentary <strong>${d.planName}</strong> access has ended and your account is now on the free plan. Your data and account are unchanged.</p><p><a href="${d.upgradeUrl}">Choose a plan</a> to restore paid features.</p>`
    ),
    text: `Your complimentary ${d.planName} access has ended and your account is now on the free plan. Your data and account are unchanged. Restore paid features: ${d.upgradeUrl}\n`,
  };
}
