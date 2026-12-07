import { formatInTimeZone } from 'date-fns-tz';

/**
 * All "today" logic uses the clinic's timezone, never the server clock (the server runs in UTC).
 * `now` is injectable for tests.
 */

export interface ClinicNow {
  /** Clinic-local date, "yyyy-MM-dd". */
  date: string;
  /** Clinic-local time, "HH:mm". */
  time: string;
  /** 0 = Sunday … 6 = Saturday (matches DoctorHours.weekday). */
  weekday: number;
  /** Minutes since local midnight. */
  minuteOfDay: number;
}

export function clinicNow(tz: string, now: Date = new Date()): ClinicNow {
  const date = formatInTimeZone(now, tz, 'yyyy-MM-dd');
  const time = formatInTimeZone(now, tz, 'HH:mm');
  const isoWeekday = Number(formatInTimeZone(now, tz, 'i')); // 1 = Monday … 7 = Sunday
  return { date, time, weekday: isoWeekday % 7, minuteOfDay: hhmmToMinutes(time) };
}

/**
 * The clinic-local date as a Date at UTC midnight — the value to store in `QueueDay.date`
 * (`@db.Date`) (D-14).
 */
export function clinicToday(tz: string, now: Date = new Date()): Date {
  return new Date(`${clinicNow(tz, now).date}T00:00:00.000Z`);
}

/** A `clinicToday`-style date moved by whole days (stays at UTC midnight). */
export function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * 24 * 60 * 60 * 1000);
}

/** Tomorrow's clinic-local date, the day patients may book ahead for (D-40). */
export function clinicTomorrow(tz: string, now: Date = new Date()): Date {
  return addDays(clinicToday(tz, now), 1);
}

/** Minutes from `now` until a clinic-local "HH:mm" today. Negative if already passed. */
export function minutesUntil(tz: string, hhmm: string, now: Date = new Date()): number {
  return hhmmToMinutes(hhmm) - clinicNow(tz, now).minuteOfDay;
}

export function hhmmToMinutes(hhmm: string): number {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm);
  if (!match) throw new Error(`Invalid time "${hhmm}", expected HH:mm`);
  return Number(match[1]) * 60 + Number(match[2]);
}
