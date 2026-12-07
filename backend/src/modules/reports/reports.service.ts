/**
 * Owner reports (Phase 4.4, F13, D-37). Aggregates only: no names, phones or token ids leave
 * this module, so there is nothing to mask (rule 7).
 *
 * - Days are queue days (clinic-local `queue_days.date`); every date in the range is listed.
 * - Peak hours bucket `created_at` (stored as UTC `timestamp`) by clinic-local hour.
 * - BOOKED tokens (D-40) count as seen / no-show / cancelled, but not in waits, estimate error
 *   or peak hours: they were taken hours before the patient arrived.
 * - Totals average over tokens, not over days.
 */
import type { ReportDay, ReportsQuery, ReportsResponse } from '@clinicq/shared';
import { Prisma } from '@prisma/client';
import { prisma } from '../../db/prisma';
import { AppError, notFound } from '../../lib/errors';
import { clinicNow } from '../../lib/time';

/** A token that was skipped and never seen: still SKIPPED, or cancelled by day-end cleanup. */
const NO_SHOW = Prisma.sql`t.skipped_at IS NOT NULL AND t.done_at IS NULL
  AND t.status IN ('SKIPPED', 'CANCELLED')`;
/** Minutes from token to call; NULL for a booked token, whose creation isn't its arrival. */
const WAIT_MIN = Prisma.sql`CASE WHEN t.source = 'BOOKED' THEN NULL
  ELSE EXTRACT(EPOCH FROM (t.called_at - t.created_at)) / 60 END`;
const CONSULT_MIN = Prisma.sql`EXTRACT(EPOCH FROM (t.done_at - t.started_at)) / 60`;
/** Rounded to 1 decimal; NULL stays NULL. */
const round1 = (expr: Prisma.Sql) => Prisma.sql`ROUND((${expr})::numeric, 1)::float8`;

interface Scope {
  clinicId: string;
  from: string;
  to: string;
  doctorId: string | null;
}

/** Tokens of my clinic's queue days in the range (optionally one doctor), with the day. */
function scopedTokens({ clinicId, from, to, doctorId }: Scope) {
  return Prisma.sql`
    SELECT qd.date AS day, t.*
    FROM tokens t
    JOIN queue_days qd ON qd.id = t.queue_day_id
    JOIN doctors d ON d.id = qd.doctor_id
    WHERE d.clinic_id = ${clinicId}
      AND qd.date BETWEEN ${from}::date AND ${to}::date
      AND (${doctorId}::text IS NULL OR qd.doctor_id = ${doctorId}::text)`;
}

export async function getReport(
  clinicId: string,
  query: ReportsQuery,
  now: Date = new Date(),
): Promise<ReportsResponse> {
  const clinic = await prisma.clinic.findUnique({
    where: { id: clinicId },
    select: { timezone: true },
  });
  if (!clinic) throw notFound('Clinic');
  const today = clinicNow(clinic.timezone, now).date;
  if (query.to > today) {
    throw new AppError('VALIDATION_ERROR', 400, 'The range cannot end after today', {
      fields: { to: 'The range cannot end after today' },
    });
  }

  const scope: Scope = {
    clinicId,
    from: query.from,
    to: query.to,
    doctorId: query.doctorId ?? null,
  };
  const scoped = scopedTokens(scope);

  const [days, hours, [totals]] = await Promise.all([
    prisma.$queryRaw<ReportDay[]>`
      WITH t AS (${scoped})
      SELECT to_char(g.day, 'YYYY-MM-DD') AS "date",
        COUNT(t.id) FILTER (WHERE t.status = 'DONE')::int AS "served",
        COUNT(t.id) FILTER (WHERE ${NO_SHOW})::int AS "noShows",
        COUNT(t.id) FILTER (WHERE t.status = 'CANCELLED' AND t.skipped_at IS NULL)::int
          AS "cancelled",
        ${round1(Prisma.sql`AVG(${WAIT_MIN}) FILTER (WHERE t.called_at IS NOT NULL)`)}
          AS "avgWaitMin",
        ${round1(Prisma.sql`AVG(${CONSULT_MIN})
          FILTER (WHERE t.done_at IS NOT NULL AND t.started_at IS NOT NULL)`)} AS "avgConsultMin"
      FROM generate_series(${scope.from}::date, ${scope.to}::date, interval '1 day') AS g(day)
      LEFT JOIN t ON t.day = g.day::date
      GROUP BY g.day
      ORDER BY g.day`,
    prisma.$queryRaw<{ hour: number; tokens: number }[]>`
      WITH t AS (${scoped})
      SELECT h.hour::int AS "hour", COUNT(t.id)::int AS "tokens"
      FROM generate_series(0, 23) AS h(hour)
      LEFT JOIN t ON t.source <> 'BOOKED' AND EXTRACT(HOUR FROM (t.created_at AT TIME ZONE 'UTC')
        AT TIME ZONE ${clinic.timezone}) = h.hour
      GROUP BY h.hour
      ORDER BY h.hour`,
    prisma.$queryRaw<
      {
        served: number;
        noShows: number;
        cancelled: number;
        avgWaitMin: number | null;
        avgConsultMin: number | null;
        estimateErrorMin: number | null;
      }[]
    >`
      WITH t AS (${scoped})
      SELECT
        COUNT(*) FILTER (WHERE t.status = 'DONE')::int AS "served",
        COUNT(*) FILTER (WHERE ${NO_SHOW})::int AS "noShows",
        COUNT(*) FILTER (WHERE t.status = 'CANCELLED' AND t.skipped_at IS NULL)::int
          AS "cancelled",
        ${round1(Prisma.sql`AVG(${WAIT_MIN}) FILTER (WHERE t.called_at IS NOT NULL)`)}
          AS "avgWaitMin",
        ${round1(Prisma.sql`AVG(${CONSULT_MIN})
          FILTER (WHERE t.done_at IS NOT NULL AND t.started_at IS NOT NULL)`)} AS "avgConsultMin",
        ${round1(Prisma.sql`AVG(ABS(t.estimated_wait_min - ${WAIT_MIN}))
          FILTER (WHERE t.called_at IS NOT NULL AND t.estimated_wait_min IS NOT NULL)`)}
          AS "estimateErrorMin"
      FROM t`,
  ]);

  const t = totals!;
  const seen = t.served + t.noShows;
  return {
    range: { from: scope.from, to: scope.to, doctorId: scope.doctorId },
    days,
    peakHours: hours,
    totals: {
      ...t,
      noShowRate: seen > 0 ? Math.round((t.noShows / seen) * 1000) / 1000 : null,
    },
  };
}
