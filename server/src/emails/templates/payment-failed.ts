import { layout, button, type RenderedEmail } from '../renderer';

export function paymentFailedEmail(d: { planName: string; updateUrl: string }): RenderedEmail {
  return {
    subject: 'Your payment failed',
    html: layout(
      'Payment failed',
      `<h2>We couldn't process your payment</h2><p>Your latest payment for the <strong>${d.planName}</strong> plan failed. Update your payment method to keep your subscription active.</p>${button(d.updateUrl, 'Update payment method')}`
    ),
    text: `Your latest payment for the ${d.planName} plan failed. Update your payment method:\n${d.updateUrl}\n`,
  };
}
