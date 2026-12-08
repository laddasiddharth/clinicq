import type { Notifier, NotifyKind } from './notifier';

/** Messages kept; older ones are dropped. An end-to-end run sends a handful. */
export const OUTBOX_LIMIT = 200;

export interface OutboxMessage {
  to: string;
  message: string;
  kind: NotifyKind | null;
  sentAt: string;
}

export interface OutboxNotifier extends Notifier {
  readonly channel: 'test';
  /** What was sent to `to`, oldest first. */
  messages(to: string): OutboxMessage[];
}

/**
 * Keeps messages in memory instead of sending them, so an end-to-end test can read the OTP
 * through `GET /test/outbox` (D-48). Env validation allows it only with NODE_ENV=test. It is
 * the one exception to rules 9 and 10: test-only, nothing in it matters after a restart.
 */
export function createOutboxNotifier(): OutboxNotifier {
  const sent: OutboxMessage[] = [];
  return {
    channel: 'test',
    async send(to, message, kind) {
      sent.push({ to, message, kind: kind ?? null, sentAt: new Date().toISOString() });
      if (sent.length > OUTBOX_LIMIT) sent.shift();
      return { ok: true, providerId: `outbox-${sent.length}` };
    },
    messages(to) {
      return sent.filter((m) => m.to === to);
    },
  };
}

export function isOutbox(notifier: Notifier): notifier is OutboxNotifier {
  return notifier.channel === 'test';
}
