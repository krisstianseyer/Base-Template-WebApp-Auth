import { esc, layout, button, type RenderedEmail } from '../renderer';

/**
 * Two audiences, one event. With `url` this is the confirmation link sent to the
 * newly added address; without it, it is the heads-up sent to the account's
 * existing primary address, which must never be able to confirm the new one.
 */
export function newEmailAddedEmail(d: { email: string; url?: string }): RenderedEmail {
  if (!d.url) {
    return {
      subject: 'A new email address was added to your account',
      html: layout(
        'New email added',
        `<h2>${esc(d.email)} was added to your account</h2><p>It is not usable until it is confirmed from that address. If you did not add it, change your password and remove the address from your account settings now.</p>`
      ),
      text: `${d.email} was added to your account. It is not usable until confirmed from that address.\n\nIf you did not add it, change your password and remove the address from your account settings now.\n`,
    };
  }
  return {
    subject: 'Confirm your new email address',
    html: layout(
      'Confirm new email',
      `<h2>Confirm ${esc(d.email)}</h2><p>This address was added to an account. Confirm it to use it as a backup. This link expires in 24 hours. If you did not do this, ignore this email.</p>${button(d.url, 'Confirm email')}`
    ),
    text: `Confirm ${d.email} (link expires in 24 hours):\n${d.url}\n\nIf you did not add this address, ignore this email.\n`,
  };
}
