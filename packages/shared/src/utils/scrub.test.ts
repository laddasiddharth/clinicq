import { describe, expect, it } from 'vitest';
import { scrubDeep, scrubText, scrubUrl } from './scrub';

describe('scrub (D-45)', () => {
  it('replaces token ids in paths', () => {
    expect(scrubUrl('https://x.vercel.app/t/3f2b8c1e-9a4d-4e2f-8b1a-0c9d8e7f6a5b')).toBe(
      'https://x.vercel.app/t/:id',
    );
    expect(scrubText('GET /public/tokens/3F2B8C1E-9A4D-4E2F-8B1A-0C9D8E7F6A5B failed')).toBe(
      'GET /public/tokens/:id failed',
    );
  });

  it('redacts Telegram bot tokens', () => {
    expect(
      scrubUrl('https://api.telegram.org/bot123456789:AAH-x_yZ0123456789abcdefghij/sendMessage'),
    ).toBe('https://api.telegram.org/bot[redacted]/sendMessage');
  });

  it('redacts phone numbers in every common form', () => {
    for (const phone of [
      '9876543210',
      '+919876543210',
      '919876543210',
      '09876543210',
      '+91 9876543210',
    ]) {
      expect(scrubText(`phone ${phone} taken`)).toBe('phone [phone] taken');
    }
  });

  it('leaves other numbers alone', () => {
    expect(scrubText('took 1796687015455 ms, token 42, port 4000')).toBe(
      'took 1796687015455 ms, token 42, port 4000',
    );
    expect(scrubText('id 5876543210')).toBe('id 5876543210'); // not a mobile (starts with 5)
  });

  it('redacts JWTs', () => {
    expect(scrubText('ticket eyJhbGciOiJIUzI1NiJ9.eyJwaG9uZSI6IjEifQ.c2lnbmF0dXJl ok')).toBe(
      'ticket [jwt] ok',
    );
  });

  it('drops query strings and fragments', () => {
    expect(scrubUrl('/api/x?otpTicket=abc&phone=9876543210#frag')).toBe('/api/x');
  });
});

describe('scrubDeep (D-45)', () => {
  it('scrubs nested strings and drops queries from url keys', () => {
    const event = {
      message: 'token for 9876543210',
      exception: { values: [{ value: 'no token 3f2b8c1e-9a4d-4e2f-8b1a-0c9d8e7f6a5b' }] },
      breadcrumbs: [
        { data: { url: '/api/public/tokens/3f2b8c1e-9a4d-4e2f-8b1a-0c9d8e7f6a5b?x=1' } },
      ],
      level: 'error',
      count: 3,
    };
    expect(scrubDeep(event)).toEqual({
      message: 'token for [phone]',
      exception: { values: [{ value: 'no token :id' }] },
      breadcrumbs: [{ data: { url: '/api/public/tokens/:id' } }],
      level: 'error',
      count: 3,
    });
    expect(event.message).toBe('token for 9876543210'); // input untouched
  });
});
