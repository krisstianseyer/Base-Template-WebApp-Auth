import { layout, type RenderedEmail } from '../renderer';

export function emailOtpEmail(d: { code: string; purpose: 'login' | 'step_up' }): RenderedEmail {
  const reason = d.purpose === 'login' ? 'signing in' : 'confirming a sensitive action';
  return {
    subject: `Your verification code: ${d.code}`,
    html: layout(
      'Your verification code',
      `<h2>Verification code</h2><p>Use this code for ${reason}. It expires in 10 minutes.</p><p style="font-size:28px;font-weight:700;letter-spacing:4px">${d.code}</p>`
    ),
    text: `Your verification code for ${reason} is ${d.code}. It expires in 10 minutes.\n`,
  };
}
