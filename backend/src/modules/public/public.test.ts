import type { PublicClinicResponse, StaffQueueSnapshot, TokenView } from '@clinicq/shared';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { describeDb, resetDb } from '../../../test/db';
import { createClinic, createDoctor, createStaff } from '../../../test/factories';
import { loginAs, phone } from '../../../test/http';
import { createApp } from '../../app';
import { prisma } from '../../db/prisma';
import { getPublicClinic, tokenMessage } from './public.service';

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
      },
      expect.objectContaining({ id: doctor.id, isOpenNow: true, waitingCount: 2 }),
    ]);
    expect(JSON.stringify(body)).not.toMatch(/Patient|9000/);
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
      peopleAhead: 2,
      estimate: { lowMin: 10, highMin: 20, avgConsultMinutes: 8, paused: false },
      message: null,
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
