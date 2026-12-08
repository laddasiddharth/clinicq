import { scrubDeep } from '@clinicq/shared';
import type { BrowserOptions, Breadcrumb, ErrorEvent } from '@sentry/nextjs';

/**
 * Shared by the browser and server Sentry setups (5.1, D-45). Errors only: no tracing, no
 * replay, no headers / cookies / bodies / query strings; every string is scrubbed (token ids
 * are a patient's credential, D-09; phone numbers, rule 7) before anything is sent.
 */
export function scrubEvent(event: ErrorEvent): ErrorEvent {
  if (event.request) {
    delete event.request.data;
    delete event.request.cookies;
    delete event.request.headers;
    delete event.request.query_string;
  }
  delete event.user;
  return scrubDeep(event);
}

export function scrubBreadcrumb(crumb: Breadcrumb): Breadcrumb | null {
  if (crumb.category === 'console') return null;
  return scrubDeep(crumb);
}

export function sentryOptions(dsn: string, environment: string | undefined) {
  return {
    dsn,
    environment: environment ?? process.env.NODE_ENV,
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
  } satisfies BrowserOptions;
}
