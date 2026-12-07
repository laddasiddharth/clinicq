import { z } from 'zod';

/** Longest range one report covers (D-37). */
export const REPORT_MAX_DAYS = 366;

/** A real calendar date as YYYY-MM-DD (clinic-local). */
export const IsoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD')
  .refine((s) => {
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
  }, 'Not a real date');

/** Whole days from `from` to `to`, inclusive (UTC date arithmetic on YYYY-MM-DD). */
export function daysInRange(from: string, to: string): number {
  return (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 + 1;
}

/** GET /clinics/me/reports query (D-37). "to after clinic today" is checked by the server. */
export const ReportsQuery = z
  .object({
    from: IsoDate,
    to: IsoDate,
    doctorId: z.preprocess((v) => (v === '' ? undefined : v), z.uuid().optional()),
  })
  .refine((q) => q.from <= q.to, { message: 'Start must be on or before end', path: ['from'] })
  .refine((q) => daysInRange(q.from, q.to) <= REPORT_MAX_DAYS, {
    message: `At most ${REPORT_MAX_DAYS} days`,
    path: ['from'],
  });
export type ReportsQuery = z.infer<typeof ReportsQuery>;

/** One clinic-local day. Minutes have 1 decimal; null when nothing to average (D-37). */
export interface ReportDay {
  date: string;
  served: number;
  noShows: number;
  cancelled: number;
  avgWaitMin: number | null;
  avgConsultMin: number | null;
}

export interface ReportsResponse {
  range: { from: string; to: string; doctorId: string | null };
  /** Every date in the range, oldest first, zeros on empty days. */
  days: ReportDay[];
  /** Hours 0–23, clinic-local, by token creation time. */
  peakHours: { hour: number; tokens: number }[];
  totals: {
    served: number;
    noShows: number;
    cancelled: number;
    /** noShows / (served + noShows), 0–1; null with neither. */
    noShowRate: number | null;
    avgWaitMin: number | null;
    avgConsultMin: number | null;
    /** Mean |estimate at creation − actual wait|. */
    estimateErrorMin: number | null;
  };
}
