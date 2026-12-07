import { sqlTimestamp } from '../db/sql';
import { JOB_LOCKS, type JobResult, withJobLock } from './lock';

/** Tokens keep a phone this long (DECISIONS "Retention"). */
export const PHONE_RETENTION_DAYS = 90;
/** OTP requests are only read for the last hour (rate limits, D-12); keep a day. */
export const OTP_RETENTION_HOURS = 24;

/**
 * Nightly at 03:00 Asia/Kolkata (D-38): tokens older than 90 days lose their phone
 * (`'redacted'`) and Telegram chat id; OTP requests older than 24 h are deleted. Counts and
 * reports are unaffected (they never read phones).
 */
export async function runRetention(
  now: Date = new Date(),
): Promise<JobResult<{ tokensRedacted: number; otpRequestsDeleted: number }>> {
  const phoneCutoff = new Date(now.getTime() - PHONE_RETENTION_DAYS * 24 * 60 * 60_000);
  const otpCutoff = new Date(now.getTime() - OTP_RETENTION_HOURS * 60 * 60_000);

  return withJobLock(JOB_LOCKS.retention, async (tx) => {
    const tokensRedacted = await tx.$executeRaw`
      UPDATE tokens
      SET patient_phone = 'redacted', notify_address = NULL, notify_channel = NULL
      WHERE created_at < ${sqlTimestamp(phoneCutoff)}::timestamp
        AND (patient_phone NOT IN ('', 'redacted') OR notify_address IS NOT NULL)`;
    const otpRequestsDeleted = await tx.$executeRaw`
      DELETE FROM otp_requests WHERE created_at < ${sqlTimestamp(otpCutoff)}::timestamp`;
    return { tokensRedacted, otpRequestsDeleted };
  });
}
