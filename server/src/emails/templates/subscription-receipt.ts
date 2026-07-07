import { layout, type RenderedEmail } from '../renderer';

export function subscriptionReceiptEmail(d: {
  planName: string;
  amountFormatted: string;
}): RenderedEmail {
  return {
    subject: `Receipt for your ${d.planName} subscription`,
    html: layout(
      'Payment receipt',
      `<h2>Thanks for your payment</h2><p>We received ${d.amountFormatted} for your <strong>${d.planName}</strong> subscription.</p>`
    ),
    text: `Thanks for your payment. We received ${d.amountFormatted} for your ${d.planName} subscription.\n`,
  };
}
