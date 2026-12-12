/**
 * Wait estimate (ARCHITECTURE "Wait estimate", DECISIONS "Wait times"). Pure functions only;
 * the database side (recent durations, people ahead) is in modules/queues/queues.estimate.ts.
 */
import type { WaitEstimate } from '@clinicq/shared';

/** Below this many consultations today, use the doctor's configured average. */
export const MIN_SAMPLES = 3;
/**
 * Consultations longer than this × the median are outliers (doctor took a break, etc.), and so
 * are those shorter than the median / this (Call next tapped for someone who had left).
 */
export const OUTLIER_FACTOR = 3;
/** The average never drops below this share of the doctor's configured minutes (D-52). */
export const MIN_SHARE_OF_DEFAULT = 0.5;
/** The range shown to patients: avg × 0.85 … avg × 1.15, rounded out to 5 minutes. */
const LOW_FACTOR = 0.85;
const HIGH_FACTOR = 1.15;
const STEP = 5;

export function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/**
 * Average consultation length in minutes from today's most recent durations.
 * Fewer than 3 samples → the doctor's default. Outliers (> 3 × median or < median / 3) are left
 * out. Never below half the doctor's default (nor 1 minute), so a run of instant "done" taps
 * can't promise a near-zero wait (D-52).
 */
export function rollingAverage(durations: readonly number[], defaultAvg: number): number {
  if (durations.length < MIN_SAMPLES) return defaultAvg;
  const mid = median(durations);
  const kept = durations.filter((d) => d <= OUTLIER_FACTOR * mid && d >= mid / OUTLIER_FACTOR);
  const avg = kept.reduce((sum, d) => sum + d, 0) / kept.length;
  return Math.max(1, defaultAvg * MIN_SHARE_OF_DEFAULT, avg);
}

export interface EstimateInput {
  /** WAITING tokens called before this one, + 1 if someone is with the doctor now. */
  peopleAhead: number;
  avgConsultMinutes: number;
  paused: boolean;
  /** Minutes until the session starts when the doctor hasn't called anyone yet; else 0. */
  sessionStartsInMin: number;
}

export function estimateWait(input: EstimateInput): WaitEstimate {
  const base = Math.max(0, input.sessionStartsInMin);
  const work = input.peopleAhead * input.avgConsultMinutes;
  const low = floorTo(base + work * LOW_FACTOR);
  let high = ceilTo(base + work * HIGH_FACTOR);
  if (high - low < STEP) high = low + STEP; // always a range: "0–5", "15–20"
  return {
    lowMin: low,
    highMin: high,
    avgConsultMinutes: Math.round(input.avgConsultMinutes),
    paused: input.paused,
  };
}

/** The single number stored on a token at creation, to measure estimate accuracy later. */
export function estimateMidpoint(estimate: WaitEstimate): number {
  return Math.round((estimate.lowMin + estimate.highMin) / 2);
}

// Tiny epsilon so 0.85 × 20 = 16.999999… still floors to 15 and 1.15 × 20 = 23.000…01 ceils to 25.
const floorTo = (n: number) => Math.floor((n + 1e-9) / STEP) * STEP;
const ceilTo = (n: number) => Math.ceil((n - 1e-9) / STEP) * STEP;
