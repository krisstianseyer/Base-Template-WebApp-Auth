import { layout, type RenderedEmail } from '../renderer';

export function referralEarnedEmail(d: { amountFormatted: string }): RenderedEmail {
  return {
    subject: 'You earned a referral credit',
    html: layout(
      'Referral credit earned',
      `<h2>Nice — you earned ${d.amountFormatted}</h2><p>Someone you referred just subscribed. Your ${d.amountFormatted} credit is pending and will be applied after the hold period, as long as their subscription stays in good standing.</p>`
    ),
    text: `You earned ${d.amountFormatted} in referral credit. It is pending and will apply after the hold period.\n`,
  };
}
