import type { TokenView } from '@clinicq/shared';

/**
 * Whether the token page stays in its queue's socket room. Not only while the token is
 * WAITING / CALLED / SKIPPED: staff can undo Close day, Absent today and Done for 30 s (D-17),
 * which puts a CANCELLED or DONE token back in the queue, so today's tokens keep listening.
 * Tokens of an earlier day (`PAST`) can't change any more.
 */
export function listensForUpdates(token: Pick<TokenView, 'status' | 'messageCode'>): boolean {
  return token.messageCode !== 'PAST';
}
