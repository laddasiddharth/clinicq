import { afterEach, describe, expect, it, vi } from 'vitest';
import { logger } from '../lib/logger';
import { createConsoleNotifier } from './console';
import { getNotifier, setNotifier } from './notifier';
import { createTelegramNotifier } from './telegram';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('telegram notifier', () => {
  it('posts to the Bot API and returns the message id', async () => {
    const fetchMock = vi.fn(async () => json({ ok: true, result: { message_id: 42 } }));
    const n = createTelegramNotifier('123:secret', fetchMock);

    const res = await n.send('987654', 'hello', 'ALMOST_TURN');

    expect(res).toEqual({ ok: true, providerId: '42' });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.telegram.org/bot123:secret/sendMessage');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toMatchObject({ chat_id: '987654', text: 'hello' });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('reports an API error without throwing', async () => {
    const n = createTelegramNotifier(
      '123:secret',
      vi.fn(async () => json({ ok: false, description: 'Forbidden: bot was blocked' }, 403)),
    );
    const res = await n.send('1', 'x');
    expect(res.ok).toBe(false);
    expect(res.error).toContain('blocked');
  });

  it('reports a network failure without throwing or leaking the bot token', async () => {
    const n = createTelegramNotifier(
      '123:secret',
      vi.fn(async () => {
        throw new TypeError('fetch failed for https://api.telegram.org/bot123:secret/sendMessage');
      }),
    );
    const res = await n.send('1', 'x');
    expect(res.ok).toBe(false);
    expect(res.error).not.toContain('secret');
  });
});

describe('console notifier', () => {
  afterEach(() => vi.restoreAllMocks());

  it('prints recipient and message in development', async () => {
    const info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    const res = await createConsoleNotifier({ production: false }).send(
      '+919876543123',
      'Your code is 123456',
      'OTP',
    );
    expect(res.ok).toBe(true);
    expect(JSON.stringify(info.mock.calls)).toContain('+919876543123');
    expect(JSON.stringify(info.mock.calls)).toContain('123456');
  });

  it('logs only the masked phone and the kind in production (D-30)', async () => {
    const info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    await createConsoleNotifier({ production: true }).send(
      '+919876543123',
      'Your code is 123456',
      'OTP',
    );
    const logged = JSON.stringify(info.mock.calls);
    expect(logged).toContain('98xxxxx123');
    expect(logged).toContain('OTP');
    expect(logged).not.toContain('9876543123');
    expect(logged).not.toContain('123456');
  });
});

describe('notifier registry', () => {
  afterEach(() => setNotifier(null));

  it('defaults to the console notifier in tests and can be replaced', async () => {
    expect(getNotifier().channel).toBe('console');
    const spy = { channel: 'console' as const, send: vi.fn(async () => ({ ok: true })) };
    setNotifier(spy);
    expect(getNotifier()).toBe(spy);
    setNotifier(null);
    expect(getNotifier()).not.toBe(spy);
  });
});
