import type {
  PublicClinicResponse,
  PublicDisplayResponse,
  StaffQueueSnapshot,
  TokenView,
} from '@clinicq/shared';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { describeDb, resetDb } from '../../../test/db';
import { createClinic, createDoctor, createStaff } from '../../../test/factories';
import { loginAs, phone } from '../../../test/http';
import { createApp } from '../../app';
import { prisma } from '../../db/prisma';
import { getDisplay, getPublicClinic, tokenMessage } from './public.service';

describe('tokenMessage', () => {
  const base = {
    status: 'WAITING' as const,
    queueStatus: 'OPEN' as const,
    peopleAhead: 3,
    isPast: false,
    doctorActive: true,
  };

  it.each([
    [{}, null],
    [{ peopleAhead: 0 }, "You're next."],
    [{ queueStatus: 'PAUSED' }, 'Doctor on a short break.'],
    [{ queueStatus: 'PAUSED', peopleAhead: 0 }, "Doctor on a short break. You're next."],
    [{ queueStatus: 'CLOSED' }, 'Clinic closed for today.'],
    [{ doctorActive: false }, 'Doctor unavailable today, please contact the clinic.'],
    [
      { status: 'CANCELLED', queueStatus: 'CLOSED', doctorAbsent: true },
      'Doctor unavailable today, please contact the clinic.',
    ],
    [{ status: 'CALLED', peopleAhead: 0 }, "It's your turn. Please go in."],
    [{ status: 'SKIPPED' }, 'You missed your turn. Please speak to the reception desk.'],
    [{ status: 'DONE' }, 'Consultation done. Get well soon.'],
    [{ status: 'DONE', isPast: true }, 'Consultation done. Get well soon.'],
    [{ status: 'CANCELLED' }, 'This token was cancelled.'],
    [{ status: 'CANCELLED', queueStatus: 'CLOSED' }, 'Clinic closed for today.'],
    [{ isPast: true }, 'This token was for an earlier day.'],
  ] as const)('%o → %s', (overrides, expected) => {
    expect(tokenMessage({ ...base, ...overrides })).toBe(expected);
  });
});

describeDb('public reads', () => {
  const app = createApp({ rateLimits: { enabled: false } });

  beforeEach(resetDb);
  afterAll(() => prisma.$disconnect());

  async function clinicWithTokens(n: number) {
    const clinic = await createClinic('Sunrise Clinic');
    const doctor = await createDoctor(clinic.id, 'Dr. Rao', { alwaysOpen: true });
    const ids: string[] = [];
    for (let i = 1; i <= n; i++) {
      const res = await request(app)
        .post(`/public/doctors/${doctor.id}/tokens`)
        .send({ patientName: `Patient ${i}`, patientPhone: phone(i) });
      expect(res.status).toBe(201);
      ids.push(res.body.token.id);
    }
    const desk = await loginAs(app, (await createStaff(clinic.id, 'RECEPTIONIST')).email);
    return { clinic, doctor, ids, desk };
  }

  const view = async (id: string) => {
    const res = await request(app).get(`/public/tokens/${id}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body as TokenView;
  };

  async function act(desk: request.Agent, path: string) {
    const queue = await prisma.queueDay.findFirstOrThrow();
    const res = await desk.post(path).send({ expectedVersion: queue.version });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body as StaffQueueSnapshot;
  }

  // ── clinic page ──────────────────────────────────────────────────────────

  it('clinic page: active doctors with waiting counts, no patient details', async () => {
    const { clinic, doctor } = await clinicWithTokens(2);
    await createDoctor(clinic.id, 'Dr. Away', { alwaysOpen: true, isActive: false });
    const absent = await createDoctor(clinic.id, 'Dr. Absent', { alwaysOpen: true });
    const desk = await loginAs(app, (await createStaff(clinic.id, 'OWNER')).email);
    const today = (await desk.get(`/doctors/${absent.id}/today`)).body as StaffQueueSnapshot;
    await desk.post(`/queues/${today.queueDayId}/close`).send({ expectedVersion: today.version });
    const other = await createDoctor(clinic.id, 'Dr. Bose', { alwaysOpen: true });

    const res = await request(app).get(`/public/clinics/${clinic.slug}`);
    expect(res.status).toBe(200);
    const body = res.body as PublicClinicResponse;
    expect(body.clinic).toEqual({ name: 'Sunrise Clinic', address: null, slug: clinic.slug });
    expect(body.doctors).toEqual([
      {
        id: other.id,
        name: 'Dr. Bose',
        specialty: null,
        isOpenNow: true,
        closedReason: null,
        nextOpenAt: null,
        waitingCount: 0,
        tomorrowStartsAt: expect.any(String),
        todayFull: false,
        tomorrowFull: false,
      },
      expect.objectContaining({ id: doctor.id, isOpenNow: true, waitingCount: 2 }),
    ]);
    expect(JSON.stringify(body)).not.toMatch(/Patient|9000/);
  });

  it('clinic page: served from a 30 s cache (D-46)', async () => {
    const clinic = await createClinic('Sunrise Clinic');
    const get = () => request(app).get(`/public/clinics/${clinic.slug}`);
    expect((await get()).body.clinic.name).toBe('Sunrise Clinic');

    await prisma.clinic.update({ where: { id: clinic.id }, data: { name: 'Renamed' } });
    expect((await get()).body.clinic.name).toBe('Sunrise Clinic');
  });

  it('clinic page: a queue change of that clinic refreshes it at once (D-46)', async () => {
    const { clinic, doctor } = await clinicWithTokens(1);
    const waiting = async () =>
      ((await request(app).get(`/public/clinics/${clinic.slug}`)).body as PublicClinicResponse)
        .doctors[0]!.waitingCount;
    expect(await waiting()).toBe(1);

    const res = await request(app)
      .post(`/public/doctors/${doctor.id}/tokens`)
      .send({ patientName: 'Patient 2', patientPhone: phone(2) });
    expect(res.status).toBe(201);
    // Dropped right after the commit, fire-and-forget like the broadcast (D-20).
    await vi.waitFor(async () => expect(await waiting()).toBe(2));
  });

  // D-52: the patient sees "full" before filling in the form, not after.
  it('clinic page: says when today or tomorrow has reached the daily token limit', async () => {
    const clinic = await createClinic('Sunrise Clinic');
    const doctor = await createDoctor(clinic.id, 'Dr. Full', {
      alwaysOpen: true,
      dailyTokenLimit: 1,
    });
    const page = async () =>
      ((await request(app).get(`/public/clinics/${clinic.slug}`)).body as PublicClinicResponse)
        .doctors[0]!;
    expect(await page()).toMatchObject({ todayFull: false, tomorrowFull: false });

    for (const day of ['today', 'tomorrow'] as const) {
      const res = await request(app)
        .post(`/public/doctors/${doctor.id}/tokens`)
        .send({ patientName: `Patient ${day}`, patientPhone: phone(day === 'today' ? 1 : 2), day });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
    }
    await vi.waitFor(async () =>
      expect(await page()).toMatchObject({ todayFull: true, tomorrowFull: true }),
    );
  });

  it('clinic page: unknown slug → 404', async () => {
    const res = await request(app).get('/public/clinics/nope');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });

  it('clinic page: why a doctor is not open, and when they next are', async () => {
    // Thursday 3 Dec 2026, 09:20 in Asia/Kolkata.
    const now = new Date('2026-12-03T03:50:00Z');
    const clinic = await createClinic();
    await createDoctor(clinic.id, 'A Later', {
      hours: [{ weekday: 4, startTime: '11:00', endTime: '13:00' }],
    });
    await createDoctor(clinic.id, 'B Finished', {
      hours: [
        { weekday: 4, startTime: '06:00', endTime: '08:00' },
        { weekday: 5, startTime: '10:00', endTime: '12:00' },
      ],
    });
    await createDoctor(clinic.id, 'C None');
    await createDoctor(clinic.id, 'D Soon', {
      hours: [{ weekday: 4, startTime: '10:00', endTime: '13:00' }],
    });

    const { doctors } = await getPublicClinic(clinic.slug, now);
    expect(doctors.map((d) => [d.name, d.isOpenNow, d.closedReason, d.nextOpenAt])).toEqual([
      ['A Later', false, 'TOO_EARLY', '2026-12-03T05:30:00.000Z'], // 11:00 IST
      ['B Finished', false, 'CLOSED', '2026-12-04T04:30:00.000Z'], // Fri 10:00 IST
      ['C None', false, 'NO_HOURS', null],
      ['D Soon', true, null, null], // inside the 60-min early window
    ]);
  });

  // ── token view ───────────────────────────────────────────────────────────

  it('token view: own details, position and wait range', async () => {
    const { doctor, ids } = await clinicWithTokens(3);
    const v = await view(ids[2]!);

    expect(v).toEqual({
      id: ids[2],
      tokenNo: 3,
      isPriority: false,
      status: 'WAITING',
      patientName: 'Patient 3',
      doctor: { id: doctor.id, name: 'Dr. Rao' },
      clinic: { name: 'Sunrise Clinic', slug: expect.any(String) },
      queue: {
        queueDayId: expect.any(String),
        status: 'OPEN',
        version: 3,
        currentTokenNo: null,
      },
      date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      isFuture: false,
      startsAt: null,
      peopleAhead: 2,
      estimate: { lowMin: 10, highMin: 20, avgConsultMinutes: 8, paused: false },
      message: null,
      messageCode: null,
      alerts: { telegramUrl: null, telegramLinked: false },
    });
    // Nobody else's name, and not even this patient's phone.
    expect(JSON.stringify(v)).not.toMatch(/Patient [12]|9000|\+91/);
    expect((await view(ids[0]!)).message).toBe("You're next.");
  });

  it('token view follows the queue: called, paused, skipped, done, closed', async () => {
    const { ids, desk } = await clinicWithTokens(3);
    const queueDayId = (await prisma.queueDay.findFirstOrThrow()).id;

    await act(desk, `/queues/${queueDayId}/next`);
    let v = await view(ids[0]!);
    expect(v).toMatchObject({
      status: 'CALLED',
      peopleAhead: 0,
      estimate: null,
      message: "It's your turn. Please go in.",
      messageCode: 'YOUR_TURN', // the page translates by code (D-47)
      queue: { currentTokenNo: 1 },
    });
    v = await view(ids[1]!);
    expect(v).toMatchObject({ peopleAhead: 1, message: null }); // #1 is with the doctor

    await act(desk, `/queues/${queueDayId}/pause`);
    v = await view(ids[1]!);
    expect(v.message).toBe('Doctor on a short break.');
    expect(v.estimate?.paused).toBe(true);
    await act(desk, `/queues/${queueDayId}/resume`);

    await act(desk, `/tokens/${ids[0]}/skip`);
    expect((await view(ids[0]!)).message).toBe(
      'You missed your turn. Please speak to the reception desk.',
    );
    expect((await view(ids[1]!)).message).toBe("You're next.");

    await act(desk, `/queues/${queueDayId}/next`); // #2 called
    await act(desk, `/tokens/${ids[1]}/done`);
    expect((await view(ids[1]!)).message).toBe('Consultation done. Get well soon.');
    // Nobody with the doctor now: "Now serving" is empty, as on the TV.
    expect((await view(ids[2]!)).queue.currentTokenNo).toBeNull();

    await act(desk, `/queues/${queueDayId}/close`);
    v = await view(ids[2]!);
    expect(v).toMatchObject({ status: 'CANCELLED', estimate: null });
    expect(v.message).toBe('Clinic closed for today.');
  });

  it('token view: inactive doctor and tokens from an earlier day', async () => {
    const { doctor, ids } = await clinicWithTokens(2);
    await prisma.doctor.update({ where: { id: doctor.id }, data: { isActive: false } });
    let v = await view(ids[1]!);
    expect(v.message).toBe('Doctor unavailable today, please contact the clinic.');
    expect(v.estimate).toBeNull();

    await prisma.doctor.update({ where: { id: doctor.id }, data: { isActive: true } });
    await prisma.queueDay.updateMany({ data: { date: new Date('2020-01-01T00:00:00Z') } });
    v = await view(ids[1]!);
    expect(v).toMatchObject({ peopleAhead: 0, estimate: null });
    expect(v.message).toBe('This token was for an earlier day.');
  });

  it('token view: unknown or malformed id → 404', async () => {
    for (const id of ['00000000-0000-4000-8000-000000000000', 'not-a-uuid']) {
      const res = await request(app).get(`/public/tokens/${id}`);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
    }
  });
});

describeDb('patient cancel (F10, D-23)', () => {
  const app = createApp({ rateLimits: { enabled: false } });

  beforeEach(resetDb);
  afterAll(() => prisma.$disconnect());

  async function setup(n: number) {
    const clinic = await createClinic('Sunrise Clinic');
    const doctor = await createDoctor(clinic.id, 'Dr. Rao', { alwaysOpen: true });
    const ids: string[] = [];
    for (let i = 1; i <= n; i++) {
      const res = await request(app)
        .post(`/public/doctors/${doctor.id}/tokens`)
        .send({ patientName: `Patient ${i}`, patientPhone: phone(i) });
      expect(res.status).toBe(201);
      ids.push(res.body.token.id);
    }
    const desk = await loginAs(app, (await createStaff(clinic.id, 'RECEPTIONIST')).email);
    return { doctor, ids, desk };
  }

  async function act(desk: request.Agent, path: string) {
    const queue = await prisma.queueDay.findFirstOrThrow();
    const res = await desk.post(path).send({ expectedVersion: queue.version });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body as StaffQueueSnapshot;
  }

  const cancel = (id: string) => request(app).delete(`/public/tokens/${id}`);
  const cancelEvents = (tokenId: string) =>
    prisma.event.findMany({ where: { tokenId, type: 'CANCELLED' } });

  it('WAITING → CANCELLED: returns the token view, writes one event, bumps the version', async () => {
    const { ids } = await setup(3);
    const before = await prisma.queueDay.findFirstOrThrow();

    const res = await cancel(ids[1]!);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const v = res.body as TokenView;
    expect(v).toMatchObject({ id: ids[1], status: 'CANCELLED', estimate: null });
    expect(v.message).toBe('This token was cancelled.');

    const token = await prisma.token.findUniqueOrThrow({ where: { id: ids[1]! } });
    expect(token.cancelledAt).not.toBeNull();
    const events = await cancelEvents(ids[1]!);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      fromStatus: 'WAITING',
      toStatus: 'CANCELLED',
      actorStaffId: null,
      queueVersion: before.version + 1,
    });
    expect((await prisma.queueDay.findFirstOrThrow()).version).toBe(before.version + 1);

    // The token behind it moves up.
    const third = (await request(app).get(`/public/tokens/${ids[2]}`)).body as TokenView;
    expect(third.peopleAhead).toBe(1);
  });

  it('SKIPPED → CANCELLED', async () => {
    const { ids, desk } = await setup(2);
    const queueDayId = (await prisma.queueDay.findFirstOrThrow()).id;
    await act(desk, `/queues/${queueDayId}/next`);
    await act(desk, `/tokens/${ids[0]}/skip`);

    const res = await cancel(ids[0]!);
    expect(res.status).toBe(200);
    expect((await cancelEvents(ids[0]!))[0]).toMatchObject({ fromStatus: 'SKIPPED' });
  });

  it('cancelling twice → 200 both times, one event, one version bump', async () => {
    const { ids } = await setup(1);
    const before = await prisma.queueDay.findFirstOrThrow();
    expect((await cancel(ids[0]!)).status).toBe(200);
    const again = await cancel(ids[0]!);
    expect(again.status).toBe(200);
    expect((again.body as TokenView).status).toBe('CANCELLED');
    expect(await cancelEvents(ids[0]!)).toHaveLength(1);
    expect((await prisma.queueDay.findFirstOrThrow()).version).toBe(before.version + 1);
  });

  it('20 parallel cancels of one token → one event', async () => {
    const { ids } = await setup(1);
    const responses = await Promise.all(Array.from({ length: 20 }, () => cancel(ids[0]!)));
    expect(responses.every((r) => r.status === 200)).toBe(true);
    expect(await cancelEvents(ids[0]!)).toHaveLength(1);
  });

  it('CALLED or DONE → 409 INVALID_STATE', async () => {
    const { ids, desk } = await setup(2);
    const queueDayId = (await prisma.queueDay.findFirstOrThrow()).id;
    await act(desk, `/queues/${queueDayId}/next`); // #1 CALLED

    const called = await cancel(ids[0]!);
    expect(called.status).toBe(409);
    expect(called.body.error.code).toBe('INVALID_STATE');

    await act(desk, `/tokens/${ids[0]}/done`);
    const done = await cancel(ids[0]!);
    expect(done.status).toBe(409);
    expect(done.body.error.code).toBe('INVALID_STATE');
    expect(await cancelEvents(ids[0]!)).toHaveLength(0);
  });

  it('a patient cancel ends the staff Undo window (D-23)', async () => {
    const { ids, desk } = await setup(3);
    const queueDayId = (await prisma.queueDay.findFirstOrThrow()).id;
    const snap = await act(desk, `/queues/${queueDayId}/next`);
    expect(snap.undoable).not.toBeNull();

    expect((await cancel(ids[2]!)).status).toBe(200);
    const after = await desk.get(`/doctors/${snap.doctorId}/today`);
    expect((after.body as StaffQueueSnapshot).undoable).toBeNull();
  });

  it('unknown or malformed id → 404', async () => {
    for (const id of ['00000000-0000-4000-8000-000000000000', 'not-a-uuid']) {
      const res = await cancel(id);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
    }
  });
});

describeDb('waiting-room display (D-26)', () => {
  const app = createApp({ rateLimits: { enabled: false } });

  beforeEach(resetDb);
  afterAll(() => prisma.$disconnect());

  const display = async (slug: string) => {
    const res = await request(app).get(`/public/clinics/${slug}/display`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body as PublicDisplayResponse;
  };

  it('every active doctor by name; snapshot only once today has a queue; numbers only', async () => {
    const clinic = await createClinic('Sunrise Clinic');
    const rao = await createDoctor(clinic.id, 'Dr. Rao', { alwaysOpen: true });
    await createDoctor(clinic.id, 'Dr. Reddy', { alwaysOpen: true });
    await createDoctor(clinic.id, 'Dr. Away', { alwaysOpen: true, isActive: false });
    for (let i = 1; i <= 5; i++) {
      const res = await request(app)
        .post(`/public/doctors/${rao.id}/tokens`)
        .send({ patientName: `Secret Patient ${i}`, patientPhone: phone(i) });
      expect(res.status).toBe(201);
    }
    const desk = await loginAs(app, (await createStaff(clinic.id, 'RECEPTIONIST')).email);
    const queue = await prisma.queueDay.findFirstOrThrow();
    await desk.post(`/queues/${queue.id}/next`).send({ expectedVersion: queue.version });

    const body = await display(clinic.slug);
    expect(body.clinic).toEqual({ name: 'Sunrise Clinic', slug: clinic.slug });
    expect(body.doctors.map((d) => d.name)).toEqual(['Dr. Rao', 'Dr. Reddy']);
    const [raoCol, reddyCol] = body.doctors;
    expect(raoCol!.snapshot).toMatchObject({
      queueDayId: queue.id,
      status: 'OPEN',
      current: { tokenNo: 1, isPriority: false },
      waitingCount: 4,
    });
    expect(raoCol!.snapshot!.next.map((t) => t.tokenNo)).toEqual([2, 3, 4]);
    expect(reddyCol!.snapshot).toBeNull();

    const raw = JSON.stringify(body);
    expect(raw).not.toMatch(/Secret Patient|patientName|phone/i);
    // Reading the display never creates queue days (D-10).
    expect(await prisma.queueDay.count()).toBe(1);
  });

  it("an earlier day's queue is not today's", async () => {
    const clinic = await createClinic();
    const rao = await createDoctor(clinic.id, 'Dr. Rao', { alwaysOpen: true });
    await request(app)
      .post(`/public/doctors/${rao.id}/tokens`)
      .send({ patientName: 'P', patientPhone: phone(1) });
    await prisma.queueDay.updateMany({ data: { date: new Date('2020-01-01T00:00:00Z') } });
    expect((await display(clinic.slug)).doctors[0]!.snapshot).toBeNull();
  });

  it('doneForToday: no session left today, or no hours', async () => {
    const clinic = await createClinic(); // Asia/Kolkata
    // Tuesday 8 Dec 2026, 12:00 IST.
    const noon = new Date('2026-12-08T06:30:00Z');
    const morning = { weekday: 2, startTime: '09:00', endTime: '11:00' };
    await createDoctor(clinic.id, 'Dr. A Morning', { hours: [morning] });
    await createDoctor(clinic.id, 'Dr. B Evening too', {
      hours: [morning, { weekday: 2, startTime: '17:00', endTime: '20:00' }],
    });
    await createDoctor(clinic.id, 'Dr. C No hours');
    await createDoctor(clinic.id, 'Dr. D Open', {
      hours: [{ weekday: 2, startTime: '10:00', endTime: '14:00' }],
    });
    const body = await getDisplay(clinic.slug, noon);
    expect(body.doctors.map((d) => [d.name, d.doneForToday])).toEqual([
      ['Dr. A Morning', true],
      ['Dr. B Evening too', false],
      ['Dr. C No hours', true],
      ['Dr. D Open', false],
    ]);
  });

  it('unknown slug → 404', async () => {
    const res = await request(app).get('/public/clinics/no-such-clinic/display');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });
});
