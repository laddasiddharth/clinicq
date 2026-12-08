import type { TokenView } from '@clinicq/shared';
import request from 'supertest';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { describeDb, resetDb } from '../../test/db';
import { createClinic, createDoctor } from '../../test/factories';
import { phone } from '../../test/http';
import { createApp } from '../app';
import { prisma } from '../db/prisma';
import type { Notifier } from './notifier';
import { type NotifyJob, runNotifyJob } from './retry';
import {
  handleTelegramUpdate,
  setTelegramBotUsername,
  startTelegramPolling,
  type TelegramUpdate,
} from './telegram.bot';

const CHAT = 555001;

const msg = (text: string, chatId = CHAT, type = 'private'): TelegramUpdate => ({
  update_id: 1,
  message: { message_id: 1, text, chat: { id: chatId, type } },
});

describeDb('Telegram bot (3.5, D-34)', () => {
  const app = createApp({ rateLimits: { enabled: false }, requireOtp: false });
  let replies: { chatId: number; text: string }[];
  const reply = async (chatId: number, text: string) => {
    replies.push({ chatId, text });
  };

  beforeEach(async () => {
    await resetDb();
    replies = [];
  });
  afterEach(() => setTelegramBotUsername(null));
  afterAll(() => prisma.$disconnect());

  /** A doctor with `n` QR tokens (phones 1..n); returns the token ids in order. */
  async function queue(n: number, lang?: string) {
    const clinic = await createClinic();
    const doctor = await createDoctor(clinic.id, 'Dr. Rao', { alwaysOpen: true });
    const ids: string[] = [];
    for (let i = 1; i <= n; i++) {
      const res = await request(app)
        .post(`/public/doctors/${doctor.id}/tokens`)
        .send({ patientName: `Patient ${i}`, patientPhone: phone(i), lang });
      expect(res.status).toBe(201);
      ids.push(res.body.token.id as string);
    }
    return ids;
  }

  it('links a token to the chat and promises an alert later', async () => {
    const ids = await queue(5);
    await handleTelegramUpdate(msg(`/start ${ids[4]}`), { reply });

    const t = await prisma.token.findUniqueOrThrow({ where: { id: ids[4] } });
    expect(t.notifyChannel).toBe('TELEGRAM');
    expect(t.notifyAddress).toBe(String(CHAT));
    expect(replies).toHaveLength(1);
    expect(replies[0]!.text).toContain('Token 5');
    expect(replies[0]!.text).toContain("when it's almost your turn");
  });

  it('answers with the status right away when the patient is already close (D-34)', async () => {
    const ids = await queue(3);
    await handleTelegramUpdate(msg(`/start ${ids[2]}`), { reply });

    expect(replies[0]!.text).toContain('almost your turn');
    expect(replies[0]!.text).toContain('Please come near the room');
    expect((await prisma.token.findUniqueOrThrow({ where: { id: ids[2] } })).notifyAddress).toBe(
      String(CHAT),
    );
  });

  it('refuses unknown, malformed and finished tokens without linking', async () => {
    const ids = await queue(1);
    await prisma.token.update({ where: { id: ids[0] }, data: { status: 'DONE' } });

    await handleTelegramUpdate(msg('/start 00000000-0000-4000-8000-000000000000'), { reply });
    await handleTelegramUpdate(msg('/start not-a-token'), { reply });
    await handleTelegramUpdate(msg(`/start ${ids[0]}`), { reply });

    expect(replies.map((r) => r.text)).toEqual([
      expect.stringContaining("couldn't find"),
      expect.stringContaining("couldn't find"),
      expect.stringContaining('no longer active'),
    ]);
    expect(await prisma.token.count({ where: { notifyAddress: { not: null } } })).toBe(0);
  });

  it('/stop unlinks every token of the chat', async () => {
    const ids = await queue(5);
    await handleTelegramUpdate(msg(`/start ${ids[3]}`), { reply });
    await handleTelegramUpdate(msg(`/start ${ids[4]}`), { reply });
    await handleTelegramUpdate(msg('/stop'), { reply });

    expect(await prisma.token.count({ where: { notifyAddress: String(CHAT) } })).toBe(0);
    expect(replies.at(-1)!.text).toContain('turned off');
  });

  it('explains itself for a bare /start and ignores group chats', async () => {
    await handleTelegramUpdate(msg('/start'), { reply });
    await handleTelegramUpdate(msg('/start x', 999, 'group'), { reply });
    expect(replies).toHaveLength(1);
    expect(replies[0]!.text).toContain('Get alerts on Telegram');
  });

  it('delivers the almost-turn alert to the linked chat, not the phone', async () => {
    const ids = await queue(5);
    await handleTelegramUpdate(msg(`/start ${ids[4]}`), { reply });
    const sent: { to: string }[] = [];
    const telegram: Notifier = {
      channel: 'telegram',
      send: vi.fn(async (to: string) => {
        sent.push({ to });
        return { ok: true };
      }),
    };
    const job: NotifyJob = { type: 'ALMOST_TURN', tokenId: ids[4]!, attempt: 0 };
    const unlinked: NotifyJob = { type: 'ALMOST_TURN', tokenId: ids[3]!, attempt: 0 };

    expect(await runNotifyJob(job, { notifier: telegram, schedule: () => undefined })).toBe('SENT');
    expect(await runNotifyJob(unlinked, { notifier: telegram, schedule: () => undefined })).toBe(
      'SKIPPED',
    );
    expect(sent).toEqual([{ to: String(CHAT) }]);
  });

  it("speaks the language the patient's page was in; SMS stays English (D-47)", async () => {
    const ids = await queue(5, 'te');
    expect((await prisma.token.findUniqueOrThrow({ where: { id: ids[4] } })).lang).toBe('te');
    await handleTelegramUpdate(msg(`/start ${ids[4]}`), { reply });
    expect(replies[0]!.text).toContain('టోకెన్ 5');
    expect(replies[0]!.text).toContain('/stop');

    const sent: { channel: string; text: string }[] = [];
    const notifier = (channel: 'telegram' | 'console'): Notifier => ({
      channel,
      send: vi.fn(async (_to: string, text: string) => {
        sent.push({ channel, text });
        return { ok: true };
      }),
    });
    const job: NotifyJob = { type: 'ALMOST_TURN', tokenId: ids[4]!, attempt: 0 };
    await runNotifyJob(job, { notifier: notifier('telegram'), schedule: () => undefined });
    await runNotifyJob(job, { notifier: notifier('console'), schedule: () => undefined });
    expect(sent[0]!.text).toMatch(/^టోకెన్ 5, Dr\. Rao: .*\/t\//);
    expect(sent[1]!.text).toMatch(/^Token 5, Dr\. Rao: almost your turn/);

    await handleTelegramUpdate(msg('/stop'), { reply });
    expect(replies.at(-1)!.text).toMatch(/అలర్ట్‌లు/);
  });

  it('answers in all three languages when it has no token to go by', async () => {
    await handleTelegramUpdate(msg('hello'), { reply });
    expect(replies[0]!.text).toContain('Get alerts on Telegram');
    expect(replies[0]!.text).toContain('నమస్కారం');
    expect(replies[0]!.text).toContain('नमस्ते');
  });

  it('puts the Telegram link on the token page once the bot is known', async () => {
    const [id] = await queue(1);
    const before = (await request(app).get(`/public/tokens/${id}`)).body as TokenView;
    expect(before.alerts).toEqual({ telegramUrl: null, telegramLinked: false });

    setTelegramBotUsername('clinicq_demo_bot');
    await handleTelegramUpdate(msg(`/start ${id}`), { reply });
    const after = (await request(app).get(`/public/tokens/${id}`)).body as TokenView;
    expect(after.alerts).toEqual({
      telegramUrl: `https://t.me/clinicq_demo_bot?start=${id}`,
      telegramLinked: true,
    });
  });
});

describe('Telegram long polling (D-34)', () => {
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });

  it('drops any webhook, learns its name, hands updates over and moves the offset on', async () => {
    const calls: string[] = [];
    const handled: number[] = [];
    let polls = 0;
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const method = url.split('/').at(-1)!;
      calls.push(`${method} ${init?.body ?? ''}`);
      if (method === 'deleteWebhook') return json({ ok: true, result: true });
      if (method === 'getMe') return json({ ok: true, result: { username: 'clinicq_demo_bot' } });
      polls++;
      if (polls === 1) {
        return json({
          ok: true,
          result: [
            {
              update_id: 10,
              message: { message_id: 1, text: '/stop', chat: { id: 1, type: 'private' } },
            },
            {
              update_id: 11,
              message: { message_id: 2, text: '/stop', chat: { id: 2, type: 'private' } },
            },
          ],
        });
      }
      await new Promise((r) => setTimeout(r, 5)); // a real long poll waits
      return json({ ok: true, result: [] });
    });

    const bot = startTelegramPolling('123:secret', {
      fetchImpl: fetchMock as unknown as typeof fetch,
      handle: async (u) => {
        handled.push(u.update_id);
      },
      sleep: async () => undefined,
    });
    await vi.waitFor(() => expect(polls).toBeGreaterThanOrEqual(2));
    await bot.stop();

    expect(calls[0]).toMatch(/^deleteWebhook/);
    expect(calls[1]).toMatch(/^getMe/);
    expect(handled).toEqual([10, 11]);
    expect(calls.find((c) => c.startsWith('getUpdates') && c.includes('"offset":12'))).toBeTruthy();
    expect(bot.username()).toBe('clinicq_demo_bot');
  });

  it('keeps polling after a network error, after a pause', async () => {
    let polls = 0;
    const sleep = vi.fn(async () => undefined);
    const fetchMock = vi.fn(async (url: string) => {
      if (!url.endsWith('getUpdates')) return json({ ok: true, result: { username: 'b' } });
      polls++;
      if (polls === 1) throw new TypeError('fetch failed');
      await new Promise((r) => setTimeout(r, 5));
      return json({ ok: true, result: [] });
    });

    const bot = startTelegramPolling('123:secret', {
      fetchImpl: fetchMock as unknown as typeof fetch,
      handle: async () => undefined,
      sleep,
    });
    await vi.waitFor(() => expect(polls).toBeGreaterThanOrEqual(2));
    await bot.stop();
    expect(sleep).toHaveBeenCalledWith(5000);
  });
});
