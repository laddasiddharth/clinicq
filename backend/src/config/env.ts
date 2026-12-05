import { existsSync } from 'node:fs';
import { z } from 'zod';

// Load backend/.env in dev (Node's built-in loader). Tests get env from vitest.config.ts,
// production gets it from the host.
if (process.env.NODE_ENV !== 'test' && existsSync('.env')) {
  process.loadEnvFile('.env');
}

const bool = z
  .enum(['true', 'false'])
  .default('false')
  .transform((v) => v === 'true');

export const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().default(4000),
    WEB_ORIGIN: z.url().default('http://localhost:3000'),
    WEB_URL: z.url().default('http://localhost:3000'),
    DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
    JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
    COOKIE_NAME: z.string().default('cq_session'),
    REQUIRE_OTP: bool,
    NOTIFIER: z.enum(['console', 'telegram', 'msg91']).default('console'),
    TELEGRAM_BOT_TOKEN: z.string().optional(),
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
  });

const parsed = EnvSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment variables:\n' + z.prettifyError(parsed.error));
  process.exit(1);
}

export const env = parsed.data;
export type Env = typeof env;
