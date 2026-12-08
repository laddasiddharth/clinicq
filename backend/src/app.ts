import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { env } from './config/env';
import { prisma } from './db/prisma';
import { AppError } from './lib/errors';
import { logger } from './lib/logger';
import { trustedClientIp } from './middleware/clientIp';
import { errorHandler, notFoundHandler } from './middleware/error';
import type { RateLimitOptions } from './middleware/rateLimit';
import { createAuthRouter } from './modules/auth/auth.routes';
import { createClinicsRouter } from './modules/clinics/clinics.routes';
import { createDoctorsRouter } from './modules/doctors/doctors.routes';
import { createPublicRouter } from './modules/public/public.routes';
import { createQueuesRouter } from './modules/queues/queues.routes';
import { createReportsRouter } from './modules/reports/reports.routes';
import { createStaffRouter } from './modules/staff/staff.routes';
import { createTokensRouter } from './modules/tokens/tokens.routes';
import { getNotifier } from './notifications/notifier';
import { isOutbox, type OutboxNotifier } from './notifications/outbox';
import { createOutboxRouter } from './notifications/outbox.routes';

export interface AppOptions {
  /** Tests that fire many requests from one IP pass `{ enabled: false }`. */
  rateLimits?: RateLimitOptions;
  /** Override REQUIRE_OTP (tests of both modes). */
  requireOtp?: boolean;
  /** Database ping for `/health/db` (tests pass a fake). Default: `SELECT 1`. */
  dbPing?: () => Promise<unknown>;
  /** `/health/db` answers 503 when the ping takes longer than this (D-42). */
  dbPingTimeoutMs?: number;
  /** Shared with the frontend's proxy.ts: trust its client-IP header (D-43). */
  proxySecret?: string;
  /** Serve `GET /test/outbox` from this notifier. Default: the env's, if NOTIFIER=test (D-48). */
  outbox?: OutboxNotifier;
}

function envOutbox(): OutboxNotifier | undefined {
  if (env.NOTIFIER !== 'test') return undefined;
  const notifier = getNotifier();
  return isOutbox(notifier) ? notifier : undefined;
}

const defaultDbPing = () => prisma.$queryRaw`SELECT 1`;

/** Builds the Express app without listening, so tests can use it with Supertest. */
export function createApp({
  rateLimits = {},
  requireOtp = env.REQUIRE_OTP,
  dbPing = defaultDbPing,
  dbPingTimeoutMs = 2000,
  proxySecret = env.PROXY_SECRET,
  outbox = envOutbox(),
}: AppOptions = {}) {
  const app = express();

  app.set('trust proxy', 1); // behind Render / Vercel rewrites: real client IP for rate limits
  app.disable('x-powered-by');
  app.use(trustedClientIp(proxySecret)); // before logging and every rate limiter (D-43)
  app.use(helmet());
  app.use(cors({ origin: env.WEB_ORIGIN, credentials: true }));
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());
  app.use(
    pinoHttp({ logger, autoLogging: { ignore: (req) => req.url?.startsWith('/health') ?? false } }),
  );

  // D-42: /health = process is up (Render's health check, never touches the DB, so a short
  // database outage doesn't restart a healthy instance). /health/db = the uptime monitor's check.
  app.get('/health', (_req, res) => {
    res.json({ ok: true });
  });
  app.get('/health/db', async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        dbPing(),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('timeout')), dbPingTimeoutMs);
        }),
      ]);
    } catch (err) {
      logger.warn({ err }, 'health: database ping failed');
      throw new AppError('DB_UNAVAILABLE', 503, 'Database is not reachable');
    } finally {
      clearTimeout(timer);
    }
    res.json({ ok: true, db: 'up' });
  });

  app.use('/auth', createAuthRouter(rateLimits));
  app.use('/public', createPublicRouter(rateLimits, { requireOtp }));
  app.use('/clinics/me/reports', createReportsRouter());
  app.use('/clinics', createClinicsRouter(rateLimits));
  app.use('/doctors', createDoctorsRouter());
  app.use('/queues', createQueuesRouter());
  app.use('/staff', createStaffRouter());
  app.use('/tokens', createTokensRouter());
  if (outbox) app.use('/test', createOutboxRouter(outbox)); // end-to-end tests only (D-48)

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
