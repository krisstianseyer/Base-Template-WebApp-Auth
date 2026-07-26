import { esc, layout, type RenderedEmail } from '../renderer';

export function usernameChangedEmail(d: {
  oldUsername: string;
  newUsername: string;
}): RenderedEmail {
  return {
    subject: 'Your username was changed',
    html: layout(
      'Username changed',
      `<h2>Username changed</h2><p>Your username was changed from <strong>${esc(d.oldUsername)}</strong> to <strong>${esc(d.newUsername)}</strong>. If this was not you, contact support immediately.</p>`
    ),
    text: `Your username was changed from ${d.oldUsername} to ${d.newUsername}. If this was not you, contact support immediately.\n`,
  };
}
