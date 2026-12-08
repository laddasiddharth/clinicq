import { existsSync } from 'node:fs';
import { z } from 'zod';

// Load backend/.env in dev (Node's built-in loader). Tests get env from vitest.config.ts,
// production gets it from the host.
if (process.env.NODE_ENV !== 'test' && existsSync('.env')) {
  process.loadEnvFile('.env');
}

/** `KEY=` in a .env file means "not set". */
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((v) => (v === '' ? undefined : v), schema.optional());

/** Used only outside production when OTP_PEPPER is not set (D-32). */
const DEV_OTP_PEPPER = 'clinicq-dev-otp-pepper-not-for-production';

export const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().default(4000),
    WEB_ORIGIN: z.url().default('http://localhost:3000'),
    WEB_URL: z.url().default('http://localhost:3000'),
    DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
    JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
    COOKIE_NAME: z.string().default('cq_session'),
    /** Default: on in production, off elsewhere (Phase 3.3). */
    REQUIRE_OTP: optional(z.enum(['true', 'false'])),
    /** Mixed into every OTP hash. Required (32+ chars) in production. */
    OTP_PEPPER: optional(z.string()),
    /** Signs OTP tickets. Required (32+ chars) in production; JWT_SECRET elsewhere. */
    OTP_TICKET_SECRET: optional(z.string()),
    /** `test` keeps messages in memory for end-to-end tests; NODE_ENV=test only (D-48). */
    NOTIFIER: z.enum(['console', 'telegram', 'msg91', 'test']).default('console'),
    TELEGRAM_BOT_TOKEN: optional(z.string()),
    /** Long-poll the bot in this process (D-34). With several instances: true on exactly one (D-39). */
    TELEGRAM_POLLING: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),
    /** Scale-out (4.6, D-39): shared Socket.IO rooms and rate limits. Empty = one process. */
    REDIS_URL: optional(
      z.string().regex(/^rediss?:\/\//, 'REDIS_URL must start with redis:// or rediss://'),
    ),
    /** Housekeeping jobs (4.5, D-38): close stale queues, retention. Off: `false`. */
    JOBS_ENABLED: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),
    /** Rebuild the public demo clinic nightly at 02:30 IST (5.5, D-49). */
    DEMO_RESET: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    /** Shared with the frontend (Vercel): trust its x-clinicq-client-ip header (D-43). */
    PROXY_SECRET: optional(z.string().min(32, 'PROXY_SECRET must be at least 32 characters')),
    /** Error tracking (5.1, D-45). Empty = off. */
    SENTRY_DSN: optional(z.url()),
    /** Sentry environment name; default NODE_ENV. */
    SENTRY_ENVIRONMENT: optional(z.string()),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).optional(),
  })
  .superRefine((e, ctx) => {
    // D-30: fail at startup rather than silently dropping messages.
    if (e.NOTIFIER === 'telegram' && !e.TELEGRAM_BOT_TOKEN) {
      ctx.addIssue({
        code: 'custom',
        path: ['TELEGRAM_BOT_TOKEN'],
        message: 'TELEGRAM_BOT_TOKEN is required when NOTIFIER=telegram',
      });
    }
    if (e.NOTIFIER === 'msg91') {
      ctx.addIssue({
        code: 'custom',
        path: ['NOTIFIER'],
        message: 'NOTIFIER=msg91 is not implemented yet (Phase 3.5); use console or telegram',
      });
    }
    // D-48: the test notifier puts codes on an HTTP endpoint; it must never run for real.
    if (e.NOTIFIER === 'test' && e.NODE_ENV !== 'test') {
      ctx.addIssue({
        code: 'custom',
        path: ['NOTIFIER'],
        message: 'NOTIFIER=test is only allowed with NODE_ENV=test (end-to-end tests)',
      });
    }
    const production = e.NODE_ENV === 'production';
    if (production) {
      for (const key of ['OTP_PEPPER', 'OTP_TICKET_SECRET'] as const) {
        if ((e[key]?.length ?? 0) < 32) {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: `${key} must be at least 32 characters in production`,
          });
        }
      }
    }
    // D-32: a code must reach the phone number itself; Telegram only knows chat ids.
    if (production && requireOtp(e) && e.NOTIFIER === 'telegram') {
      ctx.addIssue({
        code: 'custom',
        path: ['REQUIRE_OTP'],
        message:
          'OTP codes cannot be sent with NOTIFIER=telegram. Use an SMS notifier, or set REQUIRE_OTP=false',
      });
    }
  })
  .transform((e) => ({
    ...e,
    REQUIRE_OTP: requireOtp(e),
    OTP_PEPPER: e.OTP_PEPPER ?? DEV_OTP_PEPPER,
    OTP_TICKET_SECRET: e.OTP_TICKET_SECRET ?? e.JWT_SECRET,
  }));

function requireOtp(e: { REQUIRE_OTP?: 'true' | 'false'; NODE_ENV: string }): boolean {
  return e.REQUIRE_OTP === undefined ? e.NODE_ENV === 'production' : e.REQUIRE_OTP === 'true';
}

const parsed = EnvSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment variables:\n' + z.prettifyError(parsed.error));
  process.exit(1);
}

export const env = parsed.data;
export type Env = typeof env;
