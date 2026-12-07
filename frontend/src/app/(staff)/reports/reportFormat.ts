/** Formatting shared by the reports page and its lazily-loaded charts (no Recharts here). */

/** "2026-12-01" → "1 Dec". The date is a clinic-local calendar date: format it in UTC. */
export const shortDate = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });

export const hourLabel = (h: number) =>
  h === 0 ? '12 am' : h < 12 ? `${h} am` : h === 12 ? '12 pm' : `${h - 12} pm`;

/** Minutes with one decimal, or a dash when there was nothing to average. */
export const minutes = (v: number | null) => (v === null ? '—' : `${v} min`);

/** "YYYY-MM-DD" plus `n` days (UTC arithmetic on calendar dates). */
export function addDays(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Today's date in a time zone, as YYYY-MM-DD. */
export function todayIn(timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date());
}
