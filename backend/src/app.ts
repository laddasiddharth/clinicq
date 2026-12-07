import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { env } from './config/env';
import { logger } from './lib/logger';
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

export interface AppOptions {
  /** Tests that fire many requests from one IP pass `{ enabled: false }`. */
  rateLimits?: RateLimitOptions;
  /** Override REQUIRE_OTP (tests of both modes). */
  requireOtp?: boolean;
}

/** Builds the Express app without listening, so tests can use it with Supertest. */
export function createApp({ rateLimits = {}, requireOtp = env.REQUIRE_OTP }: AppOptions = {}) {
  const app = express();

  app.set('trust proxy', 1); // behind Render / Vercel rewrites: real client IP for rate limits
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(cors({ origin: env.WEB_ORIGIN, credentials: true }));
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());
  app.use(pinoHttp({ logger, autoLogging: { ignore: (req) => req.url === '/health' } }));

  app.get('/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.use('/auth', createAuthRouter(rateLimits));
  app.use('/public', createPublicRouter(rateLimits, { requireOtp }));
  app.use('/clinics/me/reports', createReportsRouter());
  app.use('/clinics', createClinicsRouter(rateLimits));
  app.use('/doctors', createDoctorsRouter());
  app.use('/queues', createQueuesRouter());
  app.use('/staff', createStaffRouter());
  app.use('/tokens', createTokensRouter());

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
