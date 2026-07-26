import { esc, layout, type RenderedEmail } from '../renderer';

export function compEndingEmail(d: {
  username: string;
  planName: string;
  endsOn: string;
  upgradeUrl: string;
}): RenderedEmail {
  return {
    subject: `Your complimentary ${d.planName} access ends ${d.endsOn}`,
    html: layout(
      'Complimentary access ending',
      `<h2>Heads up, ${esc(d.username)}</h2><p>Your complimentary <strong>${d.planName}</strong> access is in its final covered period and ends on <strong>${d.endsOn}</strong>. After that your account returns to the free plan.</p><p><a href="${d.upgradeUrl}">Choose a plan</a> to keep uninterrupted access.</p>`
    ),
    text: `Your complimentary ${d.planName} access is in its final covered period and ends on ${d.endsOn}. After that your account returns to the free plan. Keep access: ${d.upgradeUrl}\n`,
  };
}
