import { fromZonedTime } from 'date-fns-tz';
import { clinicNow, hhmmToMinutes } from './time';

/** One row of DoctorHours: a session on a weekday (0 = Sunday), clinic-local "HH:mm". */
export interface Session {
  weekday: number;
  startTime: string;
  endTime: string;
}

/** Patients may take a token from this many minutes before a session starts (DECISIONS). */
export const EARLY_WINDOW_MINUTES = 60;

export type HoursCheck =
  | {
      ok: true;
      session: Session;
      /** 0 once the session has started; used for "doctor hasn't started yet" wait estimates. */
      minutesUntilStart: number;
    }
  | {
      ok: false;
      /** Too early: the next session today hasn't opened for tokens yet. */
      reason: 'TOO_EARLY';
      opensAt: Date;
      sessionStart: Date;
    }
  | {
      ok: false;
      /** Done for today (or no session today); `nextOpenAt` is the next session's start. */
      reason: 'CLOSED';
      nextOpenAt: Date;
    }
  | {
      ok: false;
      /** The doctor has no hours set at all. */
      reason: 'NO_HOURS';
    };

/**
 * Can a patient take a token for this doctor right now?
 * Sessions are clinic-local and must not cross midnight (validated when hours are saved).
 */
export function isAcceptingTokens(
  hours: Session[],
  tz: string,
  now: Date = new Date(),
): HoursCheck {
  if (hours.length === 0) return { ok: false, reason: 'NO_HOURS' };

  const local = clinicNow(tz, now);
  const today = sessionsOn(hours, local.weekday);

  for (const session of today) {
    const start = hhmmToMinutes(session.startTime);
    const end = hhmmToMinutes(session.endTime);
    if (local.minuteOfDay >= end) continue; // this session is over

    if (local.minuteOfDay >= start - EARLY_WINDOW_MINUTES) {
      return { ok: true, session, minutesUntilStart: Math.max(0, start - local.minuteOfDay) };
    }
    return {
      ok: false,
      reason: 'TOO_EARLY',
      opensAt: atLocal(local.date, 0, start - EARLY_WINDOW_MINUTES, tz),
      sessionStart: atLocal(local.date, 0, start, tz),
    };
  }

  // Nothing left today: find the first session in the coming week.
  for (let offset = 1; offset <= 7; offset++) {
    const [first] = sessionsOn(hours, (local.weekday + offset) % 7);
    if (first) {
      return {
        ok: false,
        reason: 'CLOSED',
        nextOpenAt: atLocal(local.date, offset, hhmmToMinutes(first.startTime), tz),
      };
    }
  }
  return { ok: false, reason: 'NO_HOURS' }; // unreachable while hours is non-empty
}

/**
 * The instant the doctor's first session starts on a clinic-local date (a `clinicToday`-style
 * Date at UTC midnight), or null when there is no session that weekday (D-40).
 */
export function firstSessionStart(hours: Session[], tz: string, date: Date): Date | null {
  const [first] = sessionsOn(hours, date.getUTCDay());
  if (!first) return null;
  return atLocal(date.toISOString().slice(0, 10), 0, hhmmToMinutes(first.startTime), tz);
}

function sessionsOn(hours: Session[], weekday: number): Session[] {
  return hours
    .filter((h) => h.weekday === weekday)
    .sort((a, b) => hhmmToMinutes(a.startTime) - hhmmToMinutes(b.startTime));
}

/** The instant of a clinic-local wall-clock time: `localDate` + `dayOffset` days, at `minutes`. */
function atLocal(localDate: string, dayOffset: number, minutes: number, tz: string): Date {
  const day = new Date(`${localDate}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + dayOffset);
  const ymd = day.toISOString().slice(0, 10);
  const wall = new Date(`${ymd}T00:00:00Z`).getTime() + minutes * 60_000;
  const wallIso = new Date(wall).toISOString().slice(0, 19); // "yyyy-MM-ddTHH:mm:ss" wall time
  return fromZonedTime(wallIso, tz);
}
