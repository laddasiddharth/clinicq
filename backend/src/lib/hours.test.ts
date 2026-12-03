import { describe, expect, it } from 'vitest';
import { isAcceptingTokens, type Session } from './hours';

const IST = 'Asia/Kolkata';

// Dr. Rao from the seed: Mon–Sat 09:00–13:00 and 17:00–20:00. Listed out of order on purpose.
const rao: Session[] = [1, 2, 3, 4, 5, 6].flatMap((weekday) => [
  { weekday, startTime: '17:00', endTime: '20:00' },
  { weekday, startTime: '09:00', endTime: '13:00' },
]);

/** A Date for a clinic-local (IST, UTC+5:30) wall-clock time. */
const ist = (date: string, time: string) => new Date(`${date}T${time}:00+05:30`);

// 2026-12-02 is a Wednesday, 2026-12-05 a Saturday, 2026-12-06 a Sunday.
const WED = '2026-12-02';

describe('isAcceptingTokens', () => {
  it('before the early window: TOO_EARLY with when tokens open and when the doctor starts', () => {
    expect(isAcceptingTokens(rao, IST, ist(WED, '07:59'))).toEqual({
      ok: false,
      reason: 'TOO_EARLY',
      opensAt: ist(WED, '08:00'),
      sessionStart: ist(WED, '09:00'),
    });
  });

  it('inside the 60-minute early window: ok, with minutes until the session starts', () => {
    const r = isAcceptingTokens(rao, IST, ist(WED, '08:00'));
    expect(r).toMatchObject({ ok: true, minutesUntilStart: 60, session: { startTime: '09:00' } });
  });

  it('during a session: ok, minutesUntilStart 0', () => {
    expect(isAcceptingTokens(rao, IST, ist(WED, '12:59'))).toMatchObject({
      ok: true,
      minutesUntilStart: 0,
    });
  });

  it('between sessions: TOO_EARLY for the evening session', () => {
    expect(isAcceptingTokens(rao, IST, ist(WED, '14:00'))).toEqual({
      ok: false,
      reason: 'TOO_EARLY',
      opensAt: ist(WED, '16:00'),
      sessionStart: ist(WED, '17:00'),
    });
    expect(isAcceptingTokens(rao, IST, ist(WED, '16:30'))).toMatchObject({
      ok: true,
      minutesUntilStart: 30,
      session: { startTime: '17:00' },
    });
  });

  it('after the last session: CLOSED with the next morning', () => {
    expect(isAcceptingTokens(rao, IST, ist(WED, '20:00'))).toEqual({
      ok: false,
      reason: 'CLOSED',
      nextOpenAt: ist('2026-12-03', '09:00'),
    });
  });

  it('Saturday night skips Sunday (no hours) to Monday', () => {
    expect(isAcceptingTokens(rao, IST, ist('2026-12-05', '21:00'))).toEqual({
      ok: false,
      reason: 'CLOSED',
      nextOpenAt: ist('2026-12-07', '09:00'),
    });
  });

  it('no hours today (Sunday): CLOSED with the next working day', () => {
    expect(isAcceptingTokens(rao, IST, ist('2026-12-06', '10:00'))).toEqual({
      ok: false,
      reason: 'CLOSED',
      nextOpenAt: ist('2026-12-07', '09:00'),
    });
  });

  it('uses clinic time, not UTC: 23:30 IST Saturday is already past Saturday sessions', () => {
    // 18:00 UTC Saturday = 23:30 IST Saturday
    const r = isAcceptingTokens(rao, IST, new Date('2026-12-05T18:00:00Z'));
    expect(r).toMatchObject({
      ok: false,
      reason: 'CLOSED',
      nextOpenAt: ist('2026-12-07', '09:00'),
    });
  });

  it('a doctor with only one weekday a week wraps around the week', () => {
    const weekly: Session[] = [{ weekday: 3, startTime: '10:00', endTime: '12:00' }];
    expect(isAcceptingTokens(weekly, IST, ist(WED, '13:00'))).toEqual({
      ok: false,
      reason: 'CLOSED',
      nextOpenAt: ist('2026-12-09', '10:00'),
    });
  });

  it('no hours at all: NO_HOURS', () => {
    expect(isAcceptingTokens([], IST, ist(WED, '10:00'))).toEqual({
      ok: false,
      reason: 'NO_HOURS',
    });
  });
});
