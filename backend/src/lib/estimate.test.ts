import { describe, expect, it } from 'vitest';
import { estimateMidpoint, estimateWait, median, rollingAverage } from './estimate';

describe('median', () => {
  it('odd, even and empty', () => {
    expect(median([5, 1, 3])).toBe(3);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBe(0);
  });
});

describe('rollingAverage', () => {
  it('uses the default with fewer than 3 samples', () => {
    expect(rollingAverage([], 8)).toBe(8);
    expect(rollingAverage([20, 20], 8)).toBe(8);
  });

  it('averages 3 or more samples', () => {
    expect(rollingAverage([6, 10, 8], 12)).toBe(8);
  });

  it('leaves out consultations longer than 3 × the median', () => {
    // median 6 → limit 18: the 45-minute one (doctor stepped out) is ignored.
    expect(rollingAverage([5, 6, 7, 45], 8)).toBe(6);
    // Exactly 3 × median is kept.
    expect(rollingAverage([5, 6, 7, 18], 8)).toBe(9);
  });

  it('leaves out consultations shorter than the median / 3 (a rushed Call next)', () => {
    // median 9 → limit 3: the two 0.2-minute taps are ignored.
    expect(rollingAverage([0.2, 9, 0.2, 9, 9], 8)).toBe(9);
  });

  // D-52: a run of instant taps must not promise "under 5 min".
  it("never goes below half the doctor's set average, nor below 1 minute", () => {
    expect(rollingAverage([0, 0, 0], 8)).toBe(4);
    expect(rollingAverage([0.1, 0.1, 0.1, 0.1], 10)).toBe(5);
    expect(rollingAverage([0, 0, 0], 1)).toBe(1);
  });
});

describe('estimateWait', () => {
  const base = { avgConsultMinutes: 8, paused: false, sessionStartsInMin: 0 };

  it('rounds the range out to 5 minutes', () => {
    // 3 × 8 = 24 → 20.4 … 27.6 → 20–30
    expect(estimateWait({ ...base, peopleAhead: 3 })).toEqual({
      lowMin: 20,
      highMin: 30,
      avgConsultMinutes: 8,
      paused: false,
    });
  });

  it('keeps exact multiples of 5 exact despite float noise', () => {
    // 2 × 10 = 20 → 17 … 23 → 15–25 (not 15–30 from 23.000000000000004)
    const e = estimateWait({ ...base, avgConsultMinutes: 10, peopleAhead: 2 });
    expect([e.lowMin, e.highMin]).toEqual([15, 25]);
  });

  it('is at least 5 minutes wide', () => {
    expect(estimateWait({ ...base, peopleAhead: 0 })).toMatchObject({ lowMin: 0, highMin: 5 });
    // 1 × 5 = 5 → 4.25 … 5.75 → 0–10
    const e = estimateWait({ ...base, avgConsultMinutes: 5, peopleAhead: 1 });
    expect([e.lowMin, e.highMin]).toEqual([0, 10]);
  });

  it('adds the time until the session starts when the doctor has not started', () => {
    // 40 + 2 × 8 → 40 + 13.6 … 40 + 18.4 → 50–60
    const e = estimateWait({ ...base, peopleAhead: 2, sessionStartsInMin: 40 });
    expect([e.lowMin, e.highMin]).toEqual([50, 60]);
  });

  it('passes the paused flag through with the same numbers', () => {
    const running = estimateWait({ ...base, peopleAhead: 4 });
    const paused = estimateWait({ ...base, peopleAhead: 4, paused: true });
    expect(paused).toEqual({ ...running, paused: true });
  });

  it('shows the average rounded to whole minutes', () => {
    expect(
      estimateWait({ ...base, avgConsultMinutes: 7.6, peopleAhead: 1 }).avgConsultMinutes,
    ).toBe(8);
  });
});

describe('estimateMidpoint', () => {
  it('is the middle of the range', () => {
    expect(estimateMidpoint({ lowMin: 20, highMin: 30, avgConsultMinutes: 8, paused: false })).toBe(
      25,
    );
    expect(estimateMidpoint({ lowMin: 0, highMin: 5, avgConsultMinutes: 8, paused: false })).toBe(
      3,
    );
  });
});
