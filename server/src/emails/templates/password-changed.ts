import { esc, layout, type RenderedEmail } from '../renderer';

export function passwordChangedEmail(d: { username: string }): RenderedEmail {
  return {
    subject: 'Your password was changed',
    html: layout(
      'Password changed',
      `<h2>Password changed</h2><p>Hi ${esc(d.username)}, your account password was just changed and all active sessions were signed out. If this was not you, reset your password immediately and contact support.</p>`
    ),
    text: `Hi ${d.username},\n\nYour account password was just changed and all sessions were signed out. If this was not you, reset your password immediately.\n`,
  };
}
