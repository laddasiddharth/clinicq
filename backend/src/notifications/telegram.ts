import type { Notifier } from './notifier';

const TIMEOUT_MS = 10_000;

interface TelegramReply {
  ok: boolean;
  result?: { message_id?: number };
  description?: string;
}

/**
 * Telegram Bot API (`sendMessage`). `to` is the chat id the bot learned when the patient tapped
 * the deep link (Phase 3.5). Errors are returned, never thrown, and never include the bot token
 * (it is part of the URL).
 */
export function createTelegramNotifier(
  botToken: string,
  fetchImpl: typeof fetch = fetch,
): Notifier {
  const url = `https://api.telegram.org/bot${botToken}/sendMessage`;
  return {
    channel: 'telegram',
    async send(to, message) {
      try {
        const res = await fetchImpl(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            chat_id: to,
            text: message,
            link_preview_options: { is_disabled: true },
          }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        const reply = (await res.json().catch(() => ({ ok: false }))) as TelegramReply;
        if (res.ok && reply.ok) {
          const id = reply.result?.message_id;
          return { ok: true, providerId: id === undefined ? undefined : String(id) };
        }
        return {
          ok: false,
          error: `telegram ${res.status}: ${reply.description ?? 'no description'}`,
        };
      } catch (err) {
        const name = err instanceof Error ? err.name : 'Error';
        return { ok: false, error: `telegram request failed (${name})` };
      }
    },
  };
}
