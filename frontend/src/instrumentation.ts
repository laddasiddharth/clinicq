import * as Sentry from '@sentry/nextjs';
import { sentryOptions } from './lib/sentry';

// Server-side error tracking on Vercel (D-45). Off unless SENTRY_DSN is set.
export async function register() {
  const dsn = process.env.SENTRY_DSN;
  if (!dsn) return;
  if (process.env.NEXT_RUNTIME === 'nodejs' || process.env.NEXT_RUNTIME === 'edge') {
    Sentry.init(sentryOptions(dsn, process.env.SENTRY_ENVIRONMENT));
  }
}

// Errors thrown while rendering server components, route handlers and proxy.
export const onRequestError = Sentry.captureRequestError;
