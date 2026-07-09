import { layout, type RenderedEmail } from '../renderer';

/** Admin-authored broadcast to all/segmented customers. Plain subject+body, no rich editor. */
export function broadcastEmail(d: { subject: string; bodyText: string }): RenderedEmail {
  const paragraphs = d.bodyText
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => `<p>${line}</p>`)
    .join('');
  return {
    subject: d.subject,
    html: layout(d.subject, paragraphs),
    text: d.bodyText,
  };
}
