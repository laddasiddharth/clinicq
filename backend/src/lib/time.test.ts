import { describe, expect, it } from 'vitest';
import { clinicNow, clinicToday, hhmmToMinutes, minutesUntil } from './time';

const IST = 'Asia/Kolkata';

describe('clinic time', () => {
  it('23:30 IST is still "today" in IST but 18:00 UTC', () => {
    const now = new Date('2026-12-02T18:00:00Z'); // = 2026-12-02 23:30 IST
    expect(clinicNow(IST, now)).toMatchObject({ date: '2026-12-02', time: '23:30' });
    expect(clinicToday(IST, now).toISOString()).toBe('2026-12-02T00:00:00.000Z');
  });

  it('00:30 IST belongs to the next day even though UTC is still the previous day', () => {
    const now = new Date('2026-12-02T19:00:00Z'); // = 2026-12-03 00:30 IST
    expect(clinicNow(IST, now).date).toBe('2026-12-03');
    expect(clinicToday(IST, now).toISOString()).toBe('2026-12-03T00:00:00.000Z');
  });

  it('weekday is 0 = Sunday … 6 = Saturday in clinic time', () => {
    expect(clinicNow(IST, new Date('2026-12-06T06:00:00Z')).weekday).toBe(0); // Sunday
    expect(clinicNow(IST, new Date('2026-12-02T06:00:00Z')).weekday).toBe(3); // Wednesday
    // Saturday 23:00 UTC is already Sunday 04:30 in IST
    expect(clinicNow(IST, new Date('2026-12-05T23:00:00Z')).weekday).toBe(0);
  });

  it('minutesUntil a session start', () => {
    const now = new Date('2026-12-02T03:00:00Z'); // 08:30 IST
    expect(minutesUntil(IST, '09:00', now)).toBe(30);
    expect(minutesUntil(IST, '08:00', now)).toBe(-30);
  });

  it('hhmmToMinutes validates input', () => {
    expect(hhmmToMinutes('17:45')).toBe(1065);
    expect(() => hhmmToMinutes('25:00')).toThrow();
    expect(() => hhmmToMinutes('9:00')).toThrow();
  });
});
