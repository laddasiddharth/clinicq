import type { ErrorEvent } from '@sentry/node';
import { describe, expect, it } from 'vitest';
import { scrubBreadcrumb, scrubEvent, sentryOptions } from './sentry';

const TOKEN_ID = '3f2b8c1e-9a4d-4e2f-8b1a-0c9d8e7f6a5b';

describe('sentry scrubbing (D-45)', () => {
  it('collects no request data, headers, cookies, bodies or DB values', () => {
    const opts = sentryOptions('https://key@o0.ingest.sentry.io/0');
    expect(opts.dataCollection).toEqual({
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      databaseQueryData: false,
    });
    expect(opts.tracesSampleRate).toBeUndefined();
  });

  it('strips request details and scrubs every string', () => {
    const event: ErrorEvent = {
      type: undefined,
      message: `Token ${TOKEN_ID} for +919876543210 failed`,
      request: {
        url: `https://api.example.com/public/tokens/${TOKEN_ID}?x=1`,
        method: 'DELETE',
        data: { patientPhone: '9876543210' },
        headers: { cookie: 'cq_session=eyJ.a.b' },
        cookies: { cq_session: 'x' },
        query_string: 'phone=9876543210',
      },
      user: { ip_address: '203.0.113.7' },
    };
    const out = scrubEvent(event);
    expect(out.message).toBe('Token :id for [phone] failed');
    expect(out.request).toEqual({
      url: 'https://api.example.com/public/tokens/:id',
      method: 'DELETE',
    });
    expect(out.user).toBeUndefined();
  });

  it('redacts the bot token from outgoing request breadcrumbs', () => {
    const crumb = scrubBreadcrumb({
      category: 'http',
      data: { url: 'https://api.telegram.org/bot123:AAH-secret_token/sendMessage', method: 'POST' },
    });
    expect(crumb?.data?.url).toBe('https://api.telegram.org/bot[redacted]/sendMessage');
  });

  it('drops console breadcrumbs', () => {
    expect(scrubBreadcrumb({ category: 'console', message: 'SMS to 9876543210' })).toBeNull();
  });
});
