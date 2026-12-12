import type { TokenView } from '@clinicq/shared';
import { describe, expect, it } from 'vitest';
import { listensForUpdates } from './liveness';

const view = (status: TokenView['status'], messageCode: TokenView['messageCode'] = null) =>
  ({ status, messageCode }) as Pick<TokenView, 'status' | 'messageCode'>;

describe('listensForUpdates', () => {
  it('listens while the token is still in the queue', () => {
    expect(listensForUpdates(view('WAITING'))).toBe(true);
    expect(listensForUpdates(view('CALLED', 'YOUR_TURN'))).toBe(true);
    expect(listensForUpdates(view('SKIPPED', 'MISSED'))).toBe(true);
  });

  // Staff can undo Close day, Absent today and Done for 30 s (D-17): the page must see the token
  // come back instead of telling the patient the clinic is closed.
  it("keeps listening after today's Done or Cancelled, which staff can undo", () => {
    expect(listensForUpdates(view('CANCELLED', 'CLINIC_CLOSED'))).toBe(true);
    expect(listensForUpdates(view('CANCELLED', 'DOCTOR_UNAVAILABLE_TODAY'))).toBe(true);
    expect(listensForUpdates(view('DONE', 'DONE'))).toBe(true);
  });

  it('stops for tokens of an earlier day, which nothing can change', () => {
    expect(listensForUpdates(view('CANCELLED', 'PAST'))).toBe(false);
    expect(listensForUpdates(view('DONE', 'PAST'))).toBe(false);
    expect(listensForUpdates(view('WAITING', 'PAST'))).toBe(false);
  });
});
