import { z } from 'zod';
import { prisma } from '../db/prisma';
import { logger } from '../lib/logger';
import { addDays, clinicToday } from '../lib/time';
import { countAhead } from '../modules/queues/queues.estimate';
import { almostTurnMessage } from './templates';
import { ALMOST_TURN_AHEAD } from './triggers';
import { env } from '../config/env';

/**
 * The patient side of Telegram alerts (Phase 3.5, D-34). The token page links to
 * `t.me/<bot>?start=<tokenId>`; tapping Start sends "/start <tokenId>" to the bot, which stores
 * the chat id on the token. "/stop" unlinks. Updates arrive by long polling, so it works on
 * localhost and on a single Render instance without a public URL.
 */

export interface TelegramUpdate {
  update_id: number;
  message?: {
    message_id: number;
    text?: string;
    chat: { id: number; type: string };
  };
}

// ── the bot's public name, for deep links ──────────────────────────────────────

let botUsername: string | null = null;

/** Learned from getMe when polling starts; null when Telegram isn't configured. */
export function getTelegramBotUsername(): string | null {
  return botUsername;
}

export function setTelegramBotUsername(name: string | null): void {
  botUsername = name;
}

// ── handling one update ───────────────────────────────────────────────────────

const TokenId = z.uuid();
const ACTIVE = new Set(['WAITING', 'CALLED', 'SKIPPED']);

const HELP =
  'Hello! I send clinic queue alerts. Open your token page and tap "Get alerts on Telegram" ' +
  'to link it here.';

export interface UpdateDeps {
  reply: (chatId: number, text: string) => Promise<void>;
}

/** React to one message. Only private chats; everything else is ignored. Never throws. */
export async function handleTelegramUpdate(update: TelegramUpdate, { reply }: UpdateDeps) {
  const message = update.message;
  if (!message?.text || message.chat.type !== 'private') return;
  const chatId = message.chat.id;
  const [command, payload] = message.text.trim().split(/\s+/, 2);

  try {
    if (command === '/stop') {
      const { count } = await prisma.token.updateMany({
        where: { notifyChannel: 'TELEGRAM', notifyAddress: String(chatId) },
        data: { notifyChannel: null, notifyAddress: null },
      });
      await reply(
        chatId,
        count > 0
          ? 'Alerts turned off. You can turn them on again from your token page.'
          : 'Alerts turned off. No tokens were linked to this chat.',
      );
      return;
    }
    if (command === '/start' && payload) {
      await reply(chatId, await linkToken(payload, chatId));
      return;
    }
    await reply(chatId, HELP);
  } catch (err) {
    logger.error({ err, updateId: update.update_id }, 'telegram update failed');
  }
}

/** Link a token to the chat and say what happens next (D-34). */
async function linkToken(payload: string, chatId: number): Promise<string> {
  const notFound = "Sorry, I couldn't find that token. Please open the link from your token page.";
  const id = TokenId.safeParse(payload);
  if (!id.success) return notFound;

  const token = await prisma.token.findUnique({
    where: { id: id.data },
    include: {
      queueDay: { include: { doctor: { select: { name: true, clinic: true } } } },
    },
  });
  if (!token) return notFound;

  const { queueDay } = token;
  // Today's tokens, and tomorrow's booked ones (D-40): alerts start on the day.
  const today = clinicToday(queueDay.doctor.clinic.timezone);
  const day = queueDay.date.getTime();
  if (day < today.getTime() || day > addDays(today, 1).getTime() || !ACTIVE.has(token.status)) {
    return `Token ${token.tokenNo} is no longer active, so there is nothing to alert you about.`;
  }

  await prisma.token.update({
    where: { id: token.id },
    data: { notifyChannel: 'TELEGRAM', notifyAddress: String(chatId) },
  });

  const who = `Token ${token.tokenNo}, ${queueDay.doctor.name}`;
  if (token.status === 'CALLED') return `${who}: it's your turn now. Please go in.`;
  if (token.status === 'SKIPPED') {
    return `${who}: you missed your turn. Please speak to the reception desk.`;
  }

  if (day > today.getTime()) {
    return `${who}: booked for tomorrow and linked. I'll message you here tomorrow when it's almost your turn. Send /stop to turn alerts off.`;
  }

  const line = await prisma.token.findMany({
    where: { queueDayId: queueDay.id, status: { in: ['WAITING', 'CALLED'] } },
    select: { id: true, status: true, isPriority: true, recalledAt: true, tokenNo: true },
  });
  if (countAhead(line, token) <= ALMOST_TURN_AHEAD) {
    // Already close: the one alert was used or skipped at creation. Say it now (D-34).
    return almostTurnMessage({
      tokenNo: token.tokenNo,
      doctorName: queueDay.doctor.name,
      link: `${env.WEB_URL}/t/${token.id}`,
    });
  }
  return `${who}: linked. I'll message you here when it's almost your turn. Send /stop to turn alerts off.`;
}

// ── long polling ──────────────────────────────────────────────────────────────

const POLL_TIMEOUT_SEC = 30;
const ERROR_PAUSE_MS = 5000;

export interface PollingDeps {
  fetchImpl?: typeof fetch;
  /** Default: `handleTelegramUpdate` replying through sendMessage. */
  handle?: (update: TelegramUpdate) => Promise<void>;
  sleep?: (ms: number) => Promise<void>;
}

interface TelegramReply<T> {
  ok: boolean;
  result?: T;
  description?: string;
}

/**
 * Poll getUpdates until stopped. The offset lives in memory: after a restart Telegram re-sends
 * unconfirmed updates, and handling them twice is harmless (linking is idempotent) — rule 9.
 * Only one process may poll a bot at a time. Errors never include the bot token.
 */
export function startTelegramPolling(botToken: string, deps: PollingDeps = {}) {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const base = `https://api.telegram.org/bot${botToken}`;
  const controller = new AbortController();
  let stopped = false;

  async function call<T>(method: string, body: object, timeoutMs = 10_000): Promise<T> {
    let res: Response;
    try {
      res = await fetchImpl(`${base}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)]),
      });
    } catch (err) {
      throw new Error(`telegram ${method} failed (${err instanceof Error ? err.name : 'Error'})`);
    }
    const reply = (await res.json().catch(() => ({ ok: false }))) as TelegramReply<T>;
    if (!res.ok || !reply.ok || reply.result === undefined) {
      throw new Error(`telegram ${method} ${res.status}: ${reply.description ?? 'no description'}`);
    }
    return reply.result;
  }

  const reply = async (chatId: number, text: string) => {
    await call('sendMessage', {
      chat_id: chatId,
      text,
      link_preview_options: { is_disabled: true },
    }).catch((err: unknown) => logger.warn({ err: String(err) }, 'telegram reply failed'));
  };
  const handle = deps.handle ?? ((u: TelegramUpdate) => handleTelegramUpdate(u, { reply }));

  const done = (async () => {
    let offset = 0;
    let ready = false;
    while (!stopped) {
      try {
        if (!ready) {
          // getUpdates refuses to work while a webhook is set.
          await call('deleteWebhook', { drop_pending_updates: false });
          const me = await call<{ username?: string }>('getMe', {});
          setTelegramBotUsername(me.username ?? null);
          logger.info({ bot: me.username }, 'telegram polling started');
          ready = true;
        }
        const updates = await call<TelegramUpdate[]>(
          'getUpdates',
          { offset, timeout: POLL_TIMEOUT_SEC, allowed_updates: ['message'] },
          (POLL_TIMEOUT_SEC + 10) * 1000,
        );
        for (const u of updates) {
          offset = Math.max(offset, u.update_id + 1);
          await handle(u);
        }
      } catch (err) {
        if (stopped) break;
        logger.warn({ err: String(err) }, 'telegram polling error');
        await sleep(ERROR_PAUSE_MS);
      }
    }
  })();

  return {
    username: getTelegramBotUsername,
    async stop() {
      stopped = true;
      controller.abort();
      await done;
    },
  };
}
