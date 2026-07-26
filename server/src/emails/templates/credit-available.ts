import { esc, layout, type RenderedEmail } from '../renderer';

export function creditAvailableEmail(d: { username: string; amount: string }): RenderedEmail {
  return {
    subject: 'You earned a referral credit',
    html: layout(
      'Credit available',
      `<h2>Nice work ${esc(d.username)}</h2><p>You earned <strong>${d.amount}</strong> in referral credit. Redeem it now as free days on a paid plan, or it will be applied automatically the next time you upgrade.</p>`
    ),
    text: `You earned ${d.amount} in referral credit. Redeem it now as free days on a paid plan, or it will be applied automatically the next time you upgrade.\n`,
  };
}
