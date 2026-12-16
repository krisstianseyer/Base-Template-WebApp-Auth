import { z } from 'zod';

/**
 * Zod-validated view of process.env. Fails fast on boot if anything required is
 * missing or malformed. The app only ever reads process.env through this module.
 */

const booleanish = z
  .string()
  .transform((v) => v.toLowerCase() === 'true' || v === '1')
  .pipe(z.boolean());

const configSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),

  APP_URL: z.string().url(),
  ADMIN_URL: z.string().url(),

  DATABASE_URL: z.string().min(1),

  // Session cookie signing keys (HMAC). Floor at 32 chars so a copied template
  // can't be deployed with a weak, guessable secret — use 32+ random bytes.
  SESSION_SECRET_PUBLIC: z.string().min(32),
  SESSION_SECRET_ADMIN: z.string().min(32),

  // 32-byte key, base64 encoded => 44 chars with padding.
  TOTP_ENC_KEY: z
    .string()
    .refine((v) => Buffer.from(v, 'base64').length === 32, {
      message: 'TOTP_ENC_KEY must be a base64-encoded 32-byte key',
    }),

  SMTP_HOST: z.string().min(1),
  SMTP_PORT: z.coerce.number().int().positive().default(61429),
  SMTP_USER: z.string().optional().default(''),
  SMTP_PASS: z.string().optional().default(''),
  SMTP_SECURE: booleanish.default(false),
  EMAIL_FROM: z.string().min(1),

  STRIPE_SECRET_KEY: z.string().min(1),
  STRIPE_WEBHOOK_SECRET: z.string().min(1),
  STRIPE_PUBLISHABLE_KEY: z.string().min(1),

  TURNSTILE_SITE_KEY: z.string().min(1),
  TURNSTILE_SECRET_KEY: z.string().min(1),
  TURNSTILE_DEV_BYPASS: booleanish.default(false),

  CF_ACCESS_ENABLED: booleanish.default(false),
  // Required when CF_ACCESS_ENABLED — the assertion header is only meaningful if
  // we can check its signature against the team's JWKS and its `aud` against
  // this specific Access application.
  CF_ACCESS_TEAM_DOMAIN: z.string().optional().default(''), // e.g. acme.cloudflareaccess.com
  CF_ACCESS_AUD: z.string().optional().default(''), // Access application audience tag

  // How many upstream proxies to trust for X-Forwarded-For / X-Forwarded-Host.
  // Getting this right is a security control: it decides whether req.ip (used by
  // rate limiting) and the Host check can be spoofed via forged headers.
  //   'false' (default) -> trust nothing; req.ip is the socket peer. Correct when
  //                        the app is exposed directly with no proxy in front.
  //   a comma list of IPs/CIDRs -> trust only those upstream addresses.
  //   'true' -> trust any upstream (spoofable; only for trusted private networks).
  // Hop counts are rejected: Fastify fails closed on them, because a hop count
  // cannot validate the immediate peer and lets a direct client spoof headers.
  TRUST_PROXY: z.string().optional().default('false'),

  SENTRY_DSN: z.string().optional().default(''),

  ADMIN_USERNAME: z.string().optional().default('admin'),
  ADMIN_EMAIL: z.string().optional().default(''),

  HIBP_CHECK_ENABLED: booleanish.default(false),
  REDIS_URL: z.string().optional(),
})
  .refine((data) => !(data.NODE_ENV === 'production' && data.TURNSTILE_DEV_BYPASS), {
    message: 'TURNSTILE_DEV_BYPASS must not be true when NODE_ENV=production',
    path: ['TURNSTILE_DEV_BYPASS'],
  })
  // Shared secrets would collapse the two session namespaces into one: a cookie
  // minted for the public app would verify against the admin key, and the only
  // thing left standing between a user and the admin API would be the `kind`
  // column check. Keep the keys independent.
  .refine((data) => data.SESSION_SECRET_PUBLIC !== data.SESSION_SECRET_ADMIN, {
    message: 'SESSION_SECRET_PUBLIC and SESSION_SECRET_ADMIN must be different secrets',
    path: ['SESSION_SECRET_ADMIN'],
  })
  // Same-host deployment defeats host-guard and lets `__Host-` cookies from one
  // namespace be presented to the other.
  .refine((data) => new URL(data.APP_URL).host !== new URL(data.ADMIN_URL).host, {
    message: 'APP_URL and ADMIN_URL must be on different hosts',
    path: ['ADMIN_URL'],
  })
  // `__Host-` cookies require Secure, which requires https. Without it the admin
  // session cookie silently fails to set in production.
  .refine(
    (data) =>
      data.NODE_ENV !== 'production' ||
      (new URL(data.APP_URL).protocol === 'https:' &&
        new URL(data.ADMIN_URL).protocol === 'https:'),
    {
      message: 'APP_URL and ADMIN_URL must use https when NODE_ENV=production',
      path: ['APP_URL'],
    },
  )
  .refine(
    (data) => !data.CF_ACCESS_ENABLED || (data.CF_ACCESS_TEAM_DOMAIN && data.CF_ACCESS_AUD),
    {
      message:
        'CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD are required when CF_ACCESS_ENABLED=true',
      path: ['CF_ACCESS_TEAM_DOMAIN'],
    },
  );

export type AppConfig = z.infer<typeof configSchema> & {
  appOrigin: URL;
  adminOrigin: URL;
  isProduction: boolean;
  currency: string;
  trustProxy: boolean | string[];
};

/** Parse TRUST_PROXY into the shape Fastify's `trustProxy` option accepts. */
function parseTrustProxy(v: string): boolean | string[] {
  const t = v.trim();
  if (t === '' || t.toLowerCase() === 'false') return false;
  if (t.toLowerCase() === 'true') return true;
  if (/^\d+$/.test(t)) {
    throw new Error(
      'TRUST_PROXY hop counts are not supported: Fastify fails closed on them. Use your proxy IPs/CIDRs instead.',
    );
  }
  return t.split(',').map((s) => s.trim()).filter(Boolean);
}

let cached: AppConfig | null = null;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = configSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  - ${i.path.join('.')}: ${i.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  const data = parsed.data;
  return {
    ...data,
    appOrigin: new URL(data.APP_URL),
    adminOrigin: new URL(data.ADMIN_URL),
    isProduction: data.NODE_ENV === 'production',
    currency: 'usd',
    trustProxy: parseTrustProxy(data.TRUST_PROXY),
  };
}

export function getConfig(): AppConfig {
  if (!cached) cached = loadConfig();
  return cached;
}

/** Test helper: force a fresh parse (e.g. after mutating process.env). */
export function resetConfigCache(): void {
  cached = null;
}
