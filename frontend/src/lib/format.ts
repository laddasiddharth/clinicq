import type { WaitEstimate } from '@clinicq/shared';

/** Clinics are in India for now; payloads carry instants, the page shows clinic-local times. */
const CLINIC_TZ = 'Asia/Kolkata';

/** "15–20 min", or "under 5 min" for the smallest range. */
export function formatWait(estimate: WaitEstimate): string {
  if (estimate.lowMin === 0 && estimate.highMin <= 5) return 'under 5 min';
  return `${estimate.lowMin}–${estimate.highMin} min`;
}

/** "10:30 am" in clinic time. */
export function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString('en-IN', {
    hour: 'numeric',
    minute: '2-digit',
    timeZone: CLINIC_TZ,
  });
}

/** "Fri 4 Dec, 10:00 am" in clinic time. */
export function formatDayTime(iso: string): string {
  return new Date(iso).toLocaleString('en-IN', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: CLINIC_TZ,
  });
}

/** "Friday 4 Dec" for a clinic-local date "yyyy-MM-dd" (a token's day, D-40). */
export function formatDate(ymd: string): string {
  return new Date(`${ymd}T00:00:00Z`).toLocaleDateString('en-IN', {
    weekday: 'long',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
}

/** "1 person" / "3 people". */
export function people(n: number): string {
  return n === 1 ? '1 person' : `${n} people`;
}
