import { esc, layout, type RenderedEmail } from '../renderer';

export function creditAppliedEmail(d: { username: string; amount: string }): RenderedEmail {
  return {
    subject: 'A referral credit was applied to your account',
    html: layout(
      'Credit applied',
      `<h2>Nice work ${esc(d.username)}</h2><p>A referral credit of <strong>${d.amount}</strong> has matured and been applied to your account balance. It will reduce your next invoice automatically.</p>`
    ),
    text: `A referral credit of ${d.amount} has been applied to your account balance and will reduce your next invoice.\n`,
  };
}
