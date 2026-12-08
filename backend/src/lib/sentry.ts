import { scrubDeep } from '@clinicq/shared';
import * as Sentry from '@sentry/node';
import { env } from '../config/env';

type Event = Sentry.ErrorEvent;
type Breadcrumb = Sentry.Breadcrumb;

/**
 * Error tracking (5.1, D-45). Off unless SENTRY_DSN is set. Errors only: no tracing, no
 * request bodies / headers / cookies / query strings / DB values, and every string is scrubbed
 * (token ids, phone numbers, JWTs, the Telegram bot token) before it leaves the process.
 */
export function sentryOptions(dsn: string): Sentry.NodeOptions {
  return {
    dsn,
    environment: env.SENTRY_ENVIRONMENT ?? env.NODE_ENV,
    release: process.env.RENDER_GIT_COMMIT, // set by Render on every deploy
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      databaseQueryData: false,
    },
    beforeSend: scrubEvent,
    beforeBreadcrumb: scrubBreadcrumb,
  };
}

export function scrubEvent(event: Event): Event {
  if (event.request) {
    delete event.request.data;
    delete event.request.cookies;
    delete event.request.headers;
    delete event.request.query_string;
  }
  delete event.user;
  return scrubDeep(event);
}

/** Console breadcrumbs are dropped: the console notifier prints message text (D-30). */
export function scrubBreadcrumb(crumb: Breadcrumb): Breadcrumb | null {
  if (crumb.category === 'console') return null;
  return scrubDeep(crumb);
}

export const sentryEnabled = Boolean(env.SENTRY_DSN);
if (env.SENTRY_DSN) Sentry.init(sentryOptions(env.SENTRY_DSN));

/** Report an unexpected error (500s, failed jobs). No-op without SENTRY_DSN. */
export function captureError(err: unknown, context?: Record<string, string>) {
  if (!sentryEnabled) return;
  Sentry.captureException(err, context ? { tags: context } : undefined);
}

/** Send what's queued before the process exits (SIGTERM on deploy). */
export async function flushSentry() {
  if (sentryEnabled) await Sentry.flush(2000);
}
