import { esc, layout, type RenderedEmail } from '../renderer';

export function recoveryCodeUsedEmail(d: {
  username: string;
  remaining: number;
}): RenderedEmail {
  return {
    subject: 'A recovery code was used on your account',
    html: layout(
      'Recovery code used',
      `<h2>Recovery code used</h2><p>Hi ${esc(d.username)}, a recovery code was just used to access your account. You have ${d.remaining} recovery code(s) left. If this was not you, reset your password and regenerate your recovery codes.</p>`
    ),
    text: `Hi ${d.username}, a recovery code was just used to access your account. ${d.remaining} recovery code(s) remain. If this was not you, secure your account immediately.\n`,
  };
}
