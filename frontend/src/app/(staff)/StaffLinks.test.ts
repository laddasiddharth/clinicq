import { describe, expect, it } from 'vitest';
import { staffLinks } from './StaffLinks';

const hrefs = (...args: Parameters<typeof staffLinks>) => staffLinks(...args).map((l) => l.href);

describe('staffLinks', () => {
  it('gives the owner admin and reports from both queue screens', () => {
    expect(hrefs('OWNER', 'panel')).toEqual(['/doctor', '/admin', '/reports']);
    expect(hrefs('OWNER', 'doctor')).toEqual(['/panel', '/admin', '/reports']);
  });

  it('gives reception the doctors page (Absent today), not owner pages', () => {
    expect(hrefs('RECEPTIONIST', 'panel')).toEqual(['/doctor', '/admin/doctors']);
  });

  it('gives a doctor only the other queue screen', () => {
    expect(hrefs('DOCTOR', 'panel')).toEqual(['/doctor']);
    expect(hrefs('DOCTOR', 'doctor')).toEqual(['/panel']);
  });
});
