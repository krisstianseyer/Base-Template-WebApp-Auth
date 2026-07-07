import type PgBoss from 'pg-boss';
import nodemailer from 'nodemailer';
import type { FastifyBaseLogger } from 'fastify';
import type { AppConfig } from '../config';
import { QUEUES } from './queue';

interface EmailJob {
  to: string;
  subject: string;
  html: string;
  text: string;
}

/**
 * Registers the send-email worker with retry + exponential backoff. The worker
 * owns the SMTP transport; the email service just enqueues rendered messages.
 */
export async function registerSendEmailWorker(
  boss: PgBoss,
  config: AppConfig,
  log: FastifyBaseLogger
): Promise<void> {
  const transport = nodemailer.createTransport({
    host: config.SMTP_HOST,
    port: config.SMTP_PORT,
    secure: config.SMTP_SECURE,
    auth: config.SMTP_USER ? { user: config.SMTP_USER, pass: config.SMTP_PASS } : undefined,
  });

  await boss.work<EmailJob>(
    QUEUES.sendEmail,
    { batchSize: 5 },
    async ([job]) => {
      if (!job) return;
      const { to, subject, html, text } = job.data;
      await transport.sendMail({ from: config.EMAIL_FROM, to, subject, html, text });
      log.info({ to, subject }, 'email sent');
    }
  );
}
