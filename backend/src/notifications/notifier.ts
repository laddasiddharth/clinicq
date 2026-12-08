import { env } from '../config/env';
import { createConsoleNotifier } from './console';
import { createOutboxNotifier } from './outbox';
import { createTelegramNotifier } from './telegram';

export type NotifyChannel = 'console' | 'telegram' | 'msg91' | 'test';

/** What a message is, for logs that must not contain its text (D-30). */
export type NotifyKind = 'ALMOST_TURN' | 'OTP';

export interface SendResult {
  ok: boolean;
  /** Provider's message id, when it gives one. */
  providerId?: string;
  /** Why it failed. Never contains secrets (bot token, auth key). */
  error?: string;
}

/**
 * One way of reaching a patient. `to` is channel-specific: an E.164 phone for console/SMS, a
 * chat id for Telegram. Implementations never throw: failures come back as `{ ok: false }` so
 * the retry loop decides what happens next.
 */
export interface Notifier {
  readonly channel: NotifyChannel;
  send(to: string, message: string, kind?: NotifyKind): Promise<SendResult>;
}

let current: Notifier | null = null;

function fromEnv(): Notifier {
  switch (env.NOTIFIER) {
    case 'telegram':
      // Env validation guarantees the token (D-30).
      return createTelegramNotifier(env.TELEGRAM_BOT_TOKEN ?? '');
    case 'msg91':
      // Rejected by env validation until an SMS provider is built (D-30); kept for exhaustiveness.
      throw new Error('NOTIFIER=msg91 is not implemented yet');
    case 'console':
      return createConsoleNotifier({ production: env.NODE_ENV === 'production' });
    case 'test':
      // Env validation allows it only with NODE_ENV=test (D-48).
      return createOutboxNotifier();
  }
}

/** The notifier picked by `NOTIFIER`, created on first use. */
export function getNotifier(): Notifier {
  current ??= fromEnv();
  return current;
}

/** Replace the notifier (tests: a spy). `null` goes back to the one from env. */
export function setNotifier(notifier: Notifier | null): void {
  current = notifier;
}
