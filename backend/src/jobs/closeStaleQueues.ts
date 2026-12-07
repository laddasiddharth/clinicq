import { clinicToday } from '../lib/time';
import { sqlTimestamp } from '../db/sql';
import { closeStaleDays } from '../modules/queues/queues.service';
import { afterQueueChange } from '../modules/queues/queues.after';
import { JOB_LOCKS, type JobResult, withJobLock } from './lock';

/**
 * Every 5 minutes (D-38): close every queue day whose date is before its clinic's today,
 * with the D-11 cleanup (WAITING/SKIPPED → CANCELLED, CALLED → DONE, events). Each clinic's
 * queues close within minutes of its local midnight; a server that slept catches up.
 * Broadcasts after commit so open token pages and TVs show "closed".
 */
export async function closeStaleQueues(
  now: Date = new Date(),
): Promise<JobResult<{ queues: number }>> {
  const res = await withJobLock(JOB_LOCKS.closeStaleQueues, async (tx) => {
    // Stale = before the clinic's local today, and still open or holding active tokens.
    const stale = await tx.$queryRaw<{ id: string; doctor_id: string; timezone: string }[]>`
      SELECT qd.id, qd.doctor_id, c.timezone
      FROM queue_days qd
      JOIN doctors d ON d.id = qd.doctor_id
      JOIN clinics c ON c.id = d.clinic_id
      WHERE qd.date < ((${sqlTimestamp(now)}::timestamp AT TIME ZONE 'UTC')
                        AT TIME ZONE c.timezone)::date
        AND (qd.status <> 'CLOSED' OR EXISTS (
          SELECT 1 FROM tokens t
          WHERE t.queue_day_id = qd.id AND t.status IN ('WAITING', 'CALLED', 'SKIPPED')))`;

    const doctors = new Map(stale.map((s) => [s.doctor_id, s.timezone]));
    for (const [doctorId, timezone] of doctors) {
      await closeStaleDays(tx, doctorId, clinicToday(timezone, now), now);
    }
    return stale.map((s) => s.id);
  });

  if (!res.ran) return res;
  for (const id of res.result) afterQueueChange(id); // after commit (D-20)
  return { ran: true, result: { queues: res.result.length } };
}
