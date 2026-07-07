import { layout, type RenderedEmail } from '../renderer';

export function subscriptionCancelledEmail(d: { planName: string }): RenderedEmail {
  return {
    subject: 'Your subscription was cancelled',
    html: layout(
      'Subscription cancelled',
      `<h2>Subscription cancelled</h2><p>Your <strong>${d.planName}</strong> subscription has been cancelled and your account has moved to the free plan. You can resubscribe at any time.</p>`
    ),
    text: `Your ${d.planName} subscription has been cancelled and your account has moved to the free plan. You can resubscribe any time.\n`,
  };
}
