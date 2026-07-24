import { esc, layout, button, type RenderedEmail } from '../renderer';

export function newEmailAddedEmail(d: { email: string; url: string }): RenderedEmail {
  return {
    subject: 'Confirm your new email address',
    html: layout(
      'Confirm new email',
      `<h2>Confirm ${esc(d.email)}</h2><p>This address was added to an account. Confirm it to use it as a backup. This link expires in 24 hours. If you did not do this, ignore this email.</p>${button(d.url, 'Confirm email')}`
    ),
    text: `Confirm ${d.email} (link expires in 24 hours):\n${d.url}\n\nIf you did not add this address, ignore this email.\n`,
  };
}
