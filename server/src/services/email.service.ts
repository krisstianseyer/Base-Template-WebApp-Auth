import nodemailer, { type Transporter } from 'nodemailer';
import type { FastifyBaseLogger } from 'fastify';
import type { AppConfig } from '../config';
import { renderEmail, type TemplateName, type TemplateData } from '../emails/renderer';
import { enqueue, QUEUES } from '../jobs/queue';

export interface SentEmail {
  to: string;
  subject: string;
  html: string;
  text: string;
  template: TemplateName;
  at: Date;
}

export interface EmailServiceOptions {
  config: AppConfig;
  log: FastifyBaseLogger;
  /** Injected transport for tests; otherwise built from SMTP config. */
  transport?: Transporter;
}

/**
 * Provider-agnostic email service. Renders a template, records it to an in-memory
 * outbox (used by tests + dev introspection), and delivers via the job queue
 * (retry/backoff). Falls back to a direct SMTP send when the queue isn't running.
 */
export function createEmailService(opts: EmailServiceOptions) {
  const { config, log } = opts;
  const outbox: SentEmail[] = [];
  let transport: Transporter | null = opts.transport ?? null;

  function getTransport(): Transporter {
    if (!transport) {
      transport = nodemailer.createTransport({
        host: config.SMTP_HOST,
        port: config.SMTP_PORT,
        secure: config.SMTP_SECURE,
        auth: config.SMTP_USER ? { user: config.SMTP_USER, pass: config.SMTP_PASS } : undefined,
      });
    }
    return transport;
  }

  async function deliver(msg: SentEmail): Promise<void> {
    // In tests we never touch SMTP; the outbox is the assertion surface.
    if (config.NODE_ENV === 'test') return;
    // Prefer the durable queue; fall back to immediate send in dev.
    const jobId = await enqueue(QUEUES.sendEmail, {
      to: msg.to,
      subject: msg.subject,
      html: msg.html,
      text: msg.text,
    }).catch(() => null);
    if (jobId) return;
    try {
      await getTransport().sendMail({
        from: config.EMAIL_FROM,
        to: msg.to,
        subject: msg.subject,
        html: msg.html,
        text: msg.text,
      });
    } catch (err) {
      log.error({ err, to: msg.to }, 'direct email send failed');
    }
  }

  return {
    outbox,
    getTransport,

    async send<N extends TemplateName>(
      to: string,
      template: N,
      data: TemplateData<N>
    ): Promise<void> {
      const rendered = renderEmail(template, data);
      const msg: SentEmail = { to, template, at: new Date(), ...rendered };
      outbox.push(msg);
      if (outbox.length > 200) outbox.shift();
      await deliver(msg);
    },

    /** Test/introspection helper. */
    lastTo(to: string): SentEmail | undefined {
      return [...outbox].reverse().find((m) => m.to.toLowerCase() === to.toLowerCase());
    },
  };
}

export type EmailService = ReturnType<typeof createEmailService>;
