import { esc, layout, button, type RenderedEmail } from '../renderer';

export function verificationEmail(d: { username: string; url: string }): RenderedEmail {
  return {
    subject: 'Confirm your email address',
    html: layout(
      'Confirm your email',
      `<h2>Welcome, ${esc(d.username)}</h2><p>Confirm this email address to finish setting up your account. This link expires in 24 hours.</p>${button(d.url, 'Confirm email')}`
    ),
    text: `Welcome, ${d.username}\n\nConfirm your email address (link expires in 24 hours):\n${d.url}\n`,
  };
}
