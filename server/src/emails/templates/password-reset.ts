import { esc, layout, button, type RenderedEmail } from '../renderer';

export function passwordResetEmail(d: { username: string; url: string }): RenderedEmail {
  return {
    subject: 'Reset your password',
    html: layout(
      'Reset your password',
      `<h2>Password reset requested</h2><p>Hi ${esc(d.username)}, use the link below to choose a new password. It expires in 30 minutes. If you did not request this, you can ignore this email.</p>${button(d.url, 'Reset password')}`
    ),
    text: `Hi ${d.username},\n\nReset your password (link expires in 30 minutes):\n${d.url}\n\nIf you did not request this, ignore this email.\n`,
  };
}
