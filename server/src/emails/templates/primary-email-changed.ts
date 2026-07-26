import { esc, layout, type RenderedEmail } from '../renderer';

export function primaryEmailChangedEmail(d: { username: string; newEmail: string }): RenderedEmail {
  return {
    subject: 'Your primary email was changed',
    html: layout(
      'Primary email changed',
      `<h2>Hi ${esc(d.username)}</h2><p>The primary email on your account is now <strong>${esc(d.newEmail)}</strong>. If you did not make this change, contact support immediately.</p>`
    ),
    text: `Hi ${d.username},\n\nYour primary email is now ${d.newEmail}. If this was not you, contact support immediately.\n`,
  };
}
