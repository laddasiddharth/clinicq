import type { TokenStatus } from '@clinicq/shared';
import type { Prisma } from '@prisma/client';
import { prisma, type Tx } from '../../db/prisma';
import { sqlDate, sqlTimestamp } from '../../db/sql';
import { clinicToday } from '../../lib/time';

export interface DoctorRef {
  doctorId: string;
  /** The clinic's IANA timezone, e.g. "Asia/Kolkata". */
  timezone: string;
}

/**
 * Today's queue for a doctor, created on first use (D-10). Closes any earlier days left
 * open first (D-11), so yesterday's leftovers never leak into today or into reports.
 *
 * Safe to call concurrently: the insert is `ON CONFLICT DO NOTHING` against the unique
 * (doctor_id, date) index, so exactly one row exists per doctor per clinic-local date.
 * Run it inside the caller's transaction (e.g. token issuing) or use `openToday`.
 */
export async function getOrCreateToday(tx: Tx, ref: DoctorRef, now: Date = new Date()) {
  return getOrCreateDay(tx, ref, clinicToday(ref.timezone, now), now);
}

/**
 * The queue for a doctor on a clinic-local `date` (today, or a later day for bookings, D-40),
 * created on first use. Days before today are closed first, exactly as for today (D-11).
 */
export async function getOrCreateDay(tx: Tx, ref: DoctorRef, date: Date, now: Date = new Date()) {
  await closeStaleDays(tx, ref.doctorId, clinicToday(ref.timezone, now), now);

  // Dates and times go in as UTC text (see db/sql.ts), never as JS Dates.
  await tx.$executeRaw`
    INSERT INTO queue_days
      (id, doctor_id, date, status, current_token_no, last_token_no, version, created_at)
    VALUES (gen_random_uuid()::text, ${ref.doctorId}, ${sqlDate(date)}::date, 'OPEN', 0, 0, 0,
      ${sqlTimestamp(now)}::timestamp)
    ON CONFLICT (doctor_id, date) DO NOTHING`;

  return tx.queueDay.findUniqueOrThrow({
    where: { doctorId_date: { doctorId: ref.doctorId, date } },
  });
}

/** `getOrCreateToday` in its own transaction, for callers that don't have one. */
export function openToday(ref: DoctorRef, now: Date = new Date()) {
  return prisma.$transaction((tx) => getOrCreateToday(tx, ref, now));
}

/**
 * End-of-day cleanup for queue days before `today` (D-11), done lazily instead of by cron:
 * WAITING / SKIPPED → CANCELLED, CALLED → DONE, queue → CLOSED. Every change writes an event.
 *
 * Idempotent and safe under concurrency: each stale day is locked (FOR UPDATE), and every
 * update is conditional on the old status, so a second caller finds nothing left to change
 * and writes no duplicate events.
 */
export async function closeStaleDays(
  tx: Tx,
  doctorId: string,
  today: Date,
  now: Date = new Date(),
) {
  const stale = await tx.$queryRaw<{ id: string }[]>`
    SELECT qd.id FROM queue_days qd
    WHERE qd.doctor_id = ${doctorId}
      AND qd.date < ${sqlDate(today)}::date
      AND (qd.status <> 'CLOSED' OR EXISTS (
        SELECT 1 FROM tokens t
        WHERE t.queue_day_id = qd.id AND t.status IN ('WAITING', 'CALLED', 'SKIPPED')))
    ORDER BY qd.date
    FOR UPDATE OF qd`;

  for (const { id: queueDayId } of stale) {
    await closeDay(tx, queueDayId, now, { meta: { reason: 'day_end' } });
  }
  return stale.length;
}

export interface CloseDayOptions {
  /** Stored on every event; the staff Close action adds undo info here. */
  meta: Prisma.InputJsonObject;
  actorStaffId?: string | null;
  /** Version the queue will have after this action; stored on events so Undo can find them. */
  queueVersion?: number;
  /** false when the caller bumps queue_days.version itself (staff actions). Default true. */
  bumpVersion?: boolean;
}

/**
 * Close one queue day now: end-of-day cleanup and the staff "Close day" action.
 * The caller must hold the queue_days row lock.
 */
export async function closeDay(tx: Tx, queueDayId: string, now: Date, opts: CloseDayOptions) {
  const { meta, actorStaffId = null, queueVersion = null, bumpVersion = true } = opts;
  const moves: { from: TokenStatus; to: TokenStatus; ids: { id: string }[] }[] = [
    {
      from: 'WAITING',
      to: 'CANCELLED',
      ids: await tx.$queryRaw`
        UPDATE tokens SET status = 'CANCELLED', cancelled_at = ${sqlTimestamp(now)}::timestamp
        WHERE queue_day_id = ${queueDayId} AND status = 'WAITING' RETURNING id`,
    },
    {
      from: 'SKIPPED',
      to: 'CANCELLED',
      ids: await tx.$queryRaw`
        UPDATE tokens SET status = 'CANCELLED', cancelled_at = ${sqlTimestamp(now)}::timestamp
        WHERE queue_day_id = ${queueDayId} AND status = 'SKIPPED' RETURNING id`,
    },
    {
      from: 'CALLED',
      to: 'DONE',
      ids: await tx.$queryRaw`
        UPDATE tokens SET status = 'DONE', done_at = ${sqlTimestamp(now)}::timestamp
        WHERE queue_day_id = ${queueDayId} AND status = 'CALLED' RETURNING id`,
    },
  ];

  const closed = await tx.$queryRaw<{ id: string }[]>`
    UPDATE queue_days SET status = 'CLOSED'
    WHERE id = ${queueDayId} AND status <> 'CLOSED' RETURNING id`;
  const changedTokens = moves.some((m) => m.ids.length > 0);
  if (bumpVersion && (closed.length > 0 || changedTokens)) {
    // Any change (including leftovers on an already-CLOSED day) bumps the version for clients.
    await tx.$executeRaw`UPDATE queue_days SET version = version + 1 WHERE id = ${queueDayId}`;
  }

  await tx.event.createMany({
    data: [
      ...moves.flatMap((m) =>
        m.ids.map(({ id }) => ({
          tokenId: id,
          queueDayId,
          type: m.to === 'DONE' ? ('DONE' as const) : ('CANCELLED' as const),
          fromStatus: m.from,
          toStatus: m.to,
          meta,
          actorStaffId,
          queueVersion,
          at: now,
        })),
      ),
      ...(closed.length > 0
        ? [{ queueDayId, type: 'QUEUE_CLOSED' as const, meta, actorStaffId, queueVersion, at: now }]
        : []),
    ],
  });
}
