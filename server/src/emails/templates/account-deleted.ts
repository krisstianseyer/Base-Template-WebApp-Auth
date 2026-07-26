import { esc, layout, type RenderedEmail } from '../renderer';

export function accountDeletedEmail(d: { username: string }): RenderedEmail {
  return {
    subject: 'Your account has been deleted',
    html: layout(
      'Account deleted',
      `<h2>Goodbye ${esc(d.username)}</h2><p>Your account has been deleted and your personal data anonymized. If you did not request this, contact support immediately.</p>`
    ),
    text: `Your account has been deleted and your personal data anonymized.\n\nIf you did not request this, contact support immediately.\n`,
  };
}
