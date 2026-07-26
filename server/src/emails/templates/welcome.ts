import { esc, layout, type RenderedEmail } from '../renderer';

export function welcomeEmail(d: { username: string }): RenderedEmail {
  return {
    subject: 'Welcome aboard',
    html: layout(
      'Welcome',
      `<h2>You're all set, ${esc(d.username)}</h2><p>Your email is verified and your account is ready. Thanks for joining.</p>`
    ),
    text: `You're all set, ${d.username}. Your email is verified and your account is ready.\n`,
  };
}
