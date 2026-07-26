import { esc, layout, type RenderedEmail } from '../renderer';

export function subscriptionWelcomeEmail(d: { username: string; planName: string }): RenderedEmail {
  return {
    subject: `Welcome to ${d.planName}`,
    html: layout(
      'Subscription active',
      `<h2>Thanks ${esc(d.username)}</h2><p>Your <strong>${d.planName}</strong> subscription is now active. You can manage it any time from your billing settings.</p>`
    ),
    text: `Thanks ${d.username},\n\nYour ${d.planName} subscription is now active.\n`,
  };
}
