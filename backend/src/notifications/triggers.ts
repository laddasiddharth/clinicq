import { prisma } from '../db/prisma';
import { logger } from '../lib/logger';
import { clinicToday } from '../lib/time';
import { compareCallOrder } from '../modules/queues/queues.order';
import { enqueueNotify, type NotifyJob } from './retry';

/** "Almost your turn" goes out once a patient has this many people or fewer ahead (D-31). */
export const ALMOST_TURN_AHEAD = 2;

export interface TriggerDeps {
  /** Where claimed notifications go. Default: `enqueueNotify` (in-process retry loop). */
  enqueue?: (job: Omit<NotifyJob, 'attempt'>) => void;
  /** Clock for "is this today's queue" (tests). */
  now?: Date;
}

/**
 * Run after any committed queue change (D-31). Finds WAITING tokens with ≤ 2 people ahead that
 * were never notified, claims each one with a conditional update (so two triggers racing on the
 * same queue send one message), writes a NOTIFIED event and enqueues the message. Nothing while
 * the queue is PAUSED or CLOSED: Resume runs this again. Returns the claimed token ids.
 */
export async function checkAlmostTurn(queueDayId: string, deps: TriggerDeps = {}) {
  const enqueue = deps.enqueue ?? enqueueNotify;

  const queue = await prisma.queueDay.findUnique({
    where: { id: queueDayId },
    select: {
      status: true,
      date: true,
      doctor: { select: { clinic: { select: { timezone: true } } } },
    },
  });
  if (queue?.status !== 'OPEN') return [];
  // Only today's queue: a booking for tomorrow must not text anyone tonight (D-40).
  if (queue.date.getTime() !== clinicToday(queue.doctor.clinic.timezone, deps.now).getTime())
    return [];

  const line = await prisma.token.findMany({
    where: { queueDayId, status: { in: ['WAITING', 'CALLED'] } },
    select: {
      id: true,
      status: true,
      isPriority: true,
      recalledAt: true,
      tokenNo: true,
      notifiedAt: true,
    },
  });
  const called = line.filter((t) => t.status === 'CALLED').length;
  const due = line
    .filter((t) => t.status === 'WAITING')
    .sort(compareCallOrder)
    .map((t, i) => ({ ...t, peopleAhead: called + i }))
    .filter((t) => t.peopleAhead <= ALMOST_TURN_AHEAD && !t.notifiedAt);

  const claimed: string[] = [];
  for (const t of due) {
    const won = await prisma.$transaction(async (tx) => {
      // The claim: only one trigger can move notified_at from NULL, and only while WAITING.
      const { count } = await tx.token.updateMany({
        where: { id: t.id, notifiedAt: null, status: 'WAITING' },
        data: { notifiedAt: new Date() },
      });
      if (count === 0) return false;
      // Not an action (no queueVersion, no actor): Undo never sees it.
      await tx.event.create({
        data: {
          tokenId: t.id,
          queueDayId,
          type: 'NOTIFIED',
          meta: { kind: 'ALMOST_TURN', peopleAhead: t.peopleAhead, tokenNo: t.tokenNo },
        },
      });
      return true;
    });
    if (won) {
      claimed.push(t.id);
      enqueue({ type: 'ALMOST_TURN', tokenId: t.id });
    }
  }
  return claimed;
}

/** Fire-and-forget `checkAlmostTurn` for routes, after commit: never fails the request. */
export function publishAlmostTurn(queueDayId: string) {
  checkAlmostTurn(queueDayId).catch((err: unknown) => {
    logger.error({ err, queueDayId }, 'almost-turn trigger failed');
  });
}
