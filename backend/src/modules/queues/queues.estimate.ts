/**
 * Database side of the wait estimate (the maths is in lib/estimate.ts).
 */
import type { WaitEstimate } from '@clinicq/shared';
import type { Token } from '@prisma/client';
import type { prisma, Tx } from '../../db/prisma';
import { estimateWait, rollingAverage } from '../../lib/estimate';
import { isAcceptingTokens, type Session } from '../../lib/hours';
import { compareCallOrder } from './queues.order';

type Db = Tx | typeof prisma;

/** How many of today's latest consultations feed the rolling average. */
export const DURATION_SAMPLES = 10;

type DurationFields = Pick<Token, 'status' | 'startedAt' | 'doneAt'>;

/**
 * Minutes per consultation (doneAt − startedAt, D-07) of the latest DONE tokens, newest first.
 * Pure version for callers that already loaded the queue's tokens (snapshots).
 */
export function recentDurations(tokens: readonly DurationFields[], limit = DURATION_SAMPLES) {
  return tokens
    .filter(
      (t): t is DurationFields & { startedAt: Date; doneAt: Date } =>
        t.status === 'DONE' && t.startedAt !== null && t.doneAt !== null,
    )
    .sort((a, b) => b.doneAt.getTime() - a.doneAt.getTime())
    .slice(0, limit)
    .map((t) => (t.doneAt.getTime() - t.startedAt.getTime()) / 60_000);
}

export async function getRecentDurations(db: Db, queueDayId: string, limit = DURATION_SAMPLES) {
  const done = await db.token.findMany({
    where: { queueDayId, status: 'DONE', startedAt: { not: null }, doneAt: { not: null } },
    select: { status: true, startedAt: true, doneAt: true },
    orderBy: { doneAt: 'desc' },
    take: limit,
  });
  return recentDurations(done, limit);
}

type OrderFields = Pick<Token, 'isPriority' | 'recalledAt' | 'tokenNo'>;

/**
 * "People ahead" (ARCHITECTURE): WAITING tokens that call-next would pick before this one,
 * + 1 if someone is with the doctor now. Pure version over already-loaded tokens.
 */
export function countAhead(
  tokens: readonly (OrderFields & Pick<Token, 'id' | 'status'>)[],
  target: OrderFields & { id?: string },
) {
  let ahead = 0;
  for (const t of tokens) {
    if (t.id === target.id) continue;
    if (t.status === 'CALLED') ahead += 1;
    else if (t.status === 'WAITING' && compareCallOrder(t, target) < 0) ahead += 1;
  }
  return ahead;
}

/** People ahead of a WAITING token (0 for any other status: it isn't in the line). */
export async function peopleAhead(
  db: Db,
  token: OrderFields & Pick<Token, 'id' | 'queueDayId' | 'status'>,
) {
  if (token.status !== 'WAITING') return 0;
  const line = await db.token.findMany({
    where: { queueDayId: token.queueDayId, status: { in: ['WAITING', 'CALLED'] } },
    select: { id: true, status: true, isPriority: true, recalledAt: true, tokenNo: true },
  });
  return countAhead(line, token);
}

/**
 * Minutes until the doctor starts, added to every wait while nobody has been called yet
 * (DECISIONS "Wait times"). 0 once anyone was called or the session is under way.
 */
export function sessionOffsetMin(hours: Session[], tz: string, now: Date, anyoneCalled: boolean) {
  if (anyoneCalled) return 0;
  const check = isAcceptingTokens(hours, tz, now);
  return check.ok ? check.minutesUntilStart : 0;
}

/** Everything an estimate needs that is the same for every token in one queue. */
export interface QueueEstimateContext {
  avgConsultMinutes: number;
  paused: boolean;
  sessionStartsInMin: number;
}

export function estimateFor(ahead: number, ctx: QueueEstimateContext): WaitEstimate {
  return estimateWait({ peopleAhead: ahead, ...ctx });
}

/** Loads the per-queue part of the estimate: rolling average, pause state, session offset. */
export async function loadEstimateContext(
  db: Db,
  queueDayId: string,
  now: Date,
): Promise<QueueEstimateContext> {
  const queue = await db.queueDay.findUniqueOrThrow({
    where: { id: queueDayId },
    select: {
      status: true,
      currentTokenNo: true,
      doctor: {
        select: {
          avgConsultMinutes: true,
          hours: true,
          clinic: { select: { timezone: true } },
        },
      },
    },
  });
  const durations = await getRecentDurations(db, queueDayId);
  return {
    avgConsultMinutes: rollingAverage(durations, queue.doctor.avgConsultMinutes),
    paused: queue.status === 'PAUSED',
    sessionStartsInMin: sessionOffsetMin(
      queue.doctor.hours,
      queue.doctor.clinic.timezone,
      now,
      queue.currentTokenNo > 0,
    ),
  };
}
