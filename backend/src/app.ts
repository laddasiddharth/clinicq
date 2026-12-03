import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { env } from './config/env';
import { logger } from './lib/logger';
import { errorHandler, notFoundHandler } from './middleware/error';
import { createAuthRouter } from './modules/auth/auth.routes';

/** Builds the Express app without listening, so tests can use it with Supertest. */
export function createApp() {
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

  app.use('/auth', createAuthRouter());

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
