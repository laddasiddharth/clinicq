import request from 'supertest';
import { afterAll, beforeEach, expect, it } from 'vitest';
import { describeDb, resetDb } from '../../../test/db';
import { createClinic, createDoctor, createStaff } from '../../../test/factories';
import { loginAs, phone } from '../../../test/http';
import { createApp } from '../../app';
import { prisma } from '../../db/prisma';
import { openToday } from '../queues/queues.service';
import { issueToken } from './tokens.service';

const IST = 'Asia/Kolkata';

describeDb('issuing tokens', () => {
  // Rate limits off: these tests send many requests from one IP on purpose.
  const app = createApp({ rateLimits: { enabled: false } });

  beforeEach(resetDb);
  afterAll(() => prisma.$disconnect());

  async function clinicWithDoctor(opts: Parameters<typeof createDoctor>[2] = {}) {
    const clinic = await createClinic();
    const doctor = await createDoctor(clinic.id, 'Dr. Rao', { alwaysOpen: true, ...opts });
    return { clinic, doctor };
  }

  const take = (doctorId: string, patientName: string, patientPhone: string) =>
    request(app).post(`/public/doctors/${doctorId}/tokens`).send({ patientName, patientPhone });

  async function queueOf(doctorId: string) {
    return prisma.queueDay.findFirstOrThrow({ where: { doctorId } });
  }

  // ── numbering ────────────────────────────────────────────────────────────

  it('50 patients at the same moment get tokens 1..50, each exactly once', async () => {
    const { doctor } = await clinicWithDoctor();

    const responses = await Promise.all(
      Array.from({ length: 50 }, (_, i) => take(doctor.id, `Patient ${i}`, phone(i))),
    );

    expect(responses.map((r) => r.status)).toEqual(Array(50).fill(201));
    const numbers = responses.map((r) => r.body.token.tokenNo as number).sort((a, b) => a - b);
    expect(numbers).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));

    const queue = await queueOf(doctor.id);
    expect(queue).toMatchObject({ lastTokenNo: 50, version: 50 });
    expect(await prisma.token.count()).toBe(50);
    expect(await prisma.event.count({ where: { type: 'CREATED' } })).toBe(50);
  });

  it('returns the new token and its queue', async () => {
    const { doctor } = await clinicWithDoctor();
    const res = await take(doctor.id, 'Ravi Kumar', '98765 43210');

    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      token: {
        id: expect.any(String),
        tokenNo: 1,
        isPriority: false,
        status: 'WAITING',
        queueDayId: (await queueOf(doctor.id)).id,
      },
      existing: false,
    });
    const stored = await prisma.token.findUniqueOrThrow({ where: { id: res.body.token.id } });
    expect(stored).toMatchObject({
      patientName: 'Ravi Kumar',
      patientPhone: '+919876543210',
      source: 'QR',
    });
  });

  // ── duplicates and families (D-03) ───────────────────────────────────────

  it('same phone + same name returns the existing token and uses no number', async () => {
    const { doctor } = await clinicWithDoctor();
    const first = await take(doctor.id, 'Ravi Kumar', '9876543210');
    const again = await take(doctor.id, '  ravi   KUMAR ', '+91 98765 43210');

    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ existing: true, token: { id: first.body.token.id } });
    expect((await queueOf(doctor.id)).lastTokenNo).toBe(1);
  });

  it('10 identical taps at the same moment create one token', async () => {
    const { doctor } = await clinicWithDoctor();
    // Open the queue first: creating it would make the racing requests wait on the insert,
    // hiding a missing row lock. An already-open queue is the realistic case.
    await openToday({ doctorId: doctor.id, timezone: IST });
    const responses = await Promise.all(
      Array.from({ length: 10 }, () => take(doctor.id, 'Ravi', '9876543210')),
    );
    expect(responses.filter((r) => r.status === 201)).toHaveLength(1);
    expect(responses.filter((r) => r.status === 200)).toHaveLength(9);
    expect(new Set(responses.map((r) => r.body.token.id)).size).toBe(1);
    expect(await prisma.token.count()).toBe(1);
  });

  it('a cancelled token is not a duplicate', async () => {
    const { doctor } = await clinicWithDoctor();
    const first = await take(doctor.id, 'Ravi', '9876543210');
    await prisma.token.update({
      where: { id: first.body.token.id },
      data: { status: 'CANCELLED' },
    });

    const again = await take(doctor.id, 'Ravi', '9876543210');
    expect(again.status).toBe(201);
    expect(again.body.token.tokenNo).toBe(2);
  });

  it('one phone may hold 3 active tokens per clinic per day, across doctors', async () => {
    const { clinic, doctor } = await clinicWithDoctor();
    const other = await createDoctor(clinic.id, 'Dr. Reddy', { alwaysOpen: true });
    const elsewhere = await createDoctor((await createClinic()).id, 'Dr. Far', {
      alwaysOpen: true,
    });

    expect((await take(doctor.id, 'Father', '9876543210')).status).toBe(201);
    expect((await take(doctor.id, 'Mother', '9876543210')).status).toBe(201);
    expect((await take(other.id, 'Child', '9876543210')).status).toBe(201);

    const fourth = await take(other.id, 'Grandma', '9876543210');
    expect(fourth.status).toBe(409);
    expect(fourth.body.error.code).toBe('PHONE_LIMIT');

    // Another clinic is counted separately.
    expect((await take(elsewhere.id, 'Grandma', '9876543210')).status).toBe(201);
  });

  // ── limits, queue state, doctor state ────────────────────────────────────

  it('daily limit: patients get QUEUE_FULL, staff walk-ins still go in and are flagged', async () => {
    const { clinic, doctor } = await clinicWithDoctor({ dailyTokenLimit: 2 });
    await take(doctor.id, 'Anil', phone(1)).expect(201);
    await take(doctor.id, 'Bina', phone(2)).expect(201);

    const full = await take(doctor.id, 'Chetan', phone(3));
    expect(full.status).toBe(409);
    expect(full.body.error).toMatchObject({
      code: 'QUEUE_FULL',
      message: "Today's tokens are full. Please visit tomorrow or call the clinic.",
    });

    await createStaff(clinic.id, 'RECEPTIONIST', { email: 'desk@test.local' });
    const desk = await loginAs(app, 'desk@test.local');
    const walkIn = await desk.post(`/doctors/${doctor.id}/tokens`).send({ patientName: 'Chetan' });
    expect(walkIn.status).toBe(201);
    expect(walkIn.body).toMatchObject({ overLimit: true, token: { tokenNo: 3 } });
  });

  it('closed queue: no new tokens for patients or staff', async () => {
    const { clinic, doctor } = await clinicWithDoctor();
    const today = await openToday({ doctorId: doctor.id, timezone: IST });
    await prisma.queueDay.update({ where: { id: today.id }, data: { status: 'CLOSED' } });

    const res = await take(doctor.id, 'Ravi', phone(1));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('QUEUE_CLOSED');

    await createStaff(clinic.id, 'RECEPTIONIST', { email: 'desk@test.local' });
    const desk = await loginAs(app, 'desk@test.local');
    const walkIn = await desk.post(`/doctors/${doctor.id}/tokens`).send({ patientName: 'Sita' });
    expect(walkIn.status).toBe(409);
    expect(walkIn.body.error.code).toBe('QUEUE_CLOSED');
  });

  it('paused queue still issues tokens', async () => {
    const { doctor } = await clinicWithDoctor();
    const today = await openToday({ doctorId: doctor.id, timezone: IST });
    await prisma.queueDay.update({ where: { id: today.id }, data: { status: 'PAUSED' } });
    expect((await take(doctor.id, 'Ravi', phone(1))).status).toBe(201);
  });

  it('inactive doctor → DOCTOR_UNAVAILABLE; unknown doctor → 404', async () => {
    const { doctor } = await clinicWithDoctor({ isActive: false });
    const res = await take(doctor.id, 'Ravi', phone(1));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('DOCTOR_UNAVAILABLE');

    const missing = await take('00000000-0000-0000-0000-000000000000', 'Ravi', phone(1));
    expect(missing.status).toBe(404);
  });

  it('outside hours: patients are told when tokens open; staff can still add walk-ins', async () => {
    const clinic = await createClinic();
    const doctor = await createDoctor(clinic.id, 'Dr. Rao', {
      hours: [{ weekday: 4, startTime: '09:00', endTime: '13:00' }], // Thursdays only
    });
    const at = new Date('2026-12-03T01:30:00+05:30'); // Thursday 01:30 IST

    const patient = issueToken(
      { doctorId: doctor.id, patientName: 'Ravi', patientPhone: '+919876543210', source: 'QR' },
      at,
    );
    await expect(patient).rejects.toMatchObject({
      code: 'OUTSIDE_HOURS',
      status: 409,
      message: 'Tokens for Dr. Rao open at 8:00 AM. The doctor starts at 9:00 AM.',
      details: { reason: 'TOO_EARLY' },
    });

    const staff = await createStaff(clinic.id, 'RECEPTIONIST');
    const walkIn = await issueToken(
      {
        doctorId: doctor.id,
        patientName: 'Sita',
        patientPhone: '',
        source: 'WALKIN',
        byStaff: { staffId: staff.id },
      },
      at,
    );
    expect(walkIn.token.tokenNo).toBe(1);
  });

  it('input is validated', async () => {
    const { doctor } = await clinicWithDoctor();
    const res = await take(doctor.id, 'R', '12345');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  // ── walk-ins (F4) ────────────────────────────────────────────────────────

  it('walk-ins: phone optional, priority stored, event records the staff member', async () => {
    const { clinic, doctor } = await clinicWithDoctor();
    const desk = await createStaff(clinic.id, 'RECEPTIONIST', { email: 'desk@test.local' });
    const agent = await loginAs(app, 'desk@test.local');

    const a = await agent.post(`/doctors/${doctor.id}/tokens`).send({ patientName: 'Elder' });
    const b = await agent.post(`/doctors/${doctor.id}/tokens`).send({ patientName: 'Elder' });
    const emergency = await agent
      .post(`/doctors/${doctor.id}/tokens`)
      .send({ patientName: 'Accident case', isPriority: true });

    // No phone → no duplicate check: two separate walk-ins with the same name.
    expect([a.status, b.status, emergency.status]).toEqual([201, 201, 201]);
    expect(emergency.body).toMatchObject({
      token: { tokenNo: 3, isPriority: true },
      existing: false,
      overLimit: false,
    });

    const stored = await prisma.token.findUniqueOrThrow({ where: { id: a.body.token.id } });
    expect(stored).toMatchObject({ patientPhone: '', source: 'WALKIN' });
    const event = await prisma.event.findFirstOrThrow({
      where: { tokenId: emergency.body.token.id },
    });
    expect(event).toMatchObject({ type: 'CREATED', toStatus: 'WAITING', actorStaffId: desk.id });
  });

  it('walk-ins need a receptionist or owner of the same clinic', async () => {
    const { clinic, doctor } = await clinicWithDoctor();
    await createStaff(clinic.id, 'DOCTOR', { email: 'doc@test.local', doctorId: doctor.id });
    const otherClinic = await createClinic();
    await createStaff(otherClinic.id, 'OWNER', { email: 'stranger@test.local' });

    expect(
      (await request(app).post(`/doctors/${doctor.id}/tokens`).send({ patientName: 'Xavier' }))
        .status,
    ).toBe(401);

    const doc = await loginAs(app, 'doc@test.local');
    expect(
      (await doc.post(`/doctors/${doctor.id}/tokens`).send({ patientName: 'Xavier' })).status,
    ).toBe(403);

    const stranger = await loginAs(app, 'stranger@test.local');
    const res = await stranger.post(`/doctors/${doctor.id}/tokens`).send({ patientName: 'Xavier' });
    expect(res.status).toBe(404);
    expect(await prisma.token.count()).toBe(0);
  });

  it('patients are rate-limited to 10 tokens per IP per hour', async () => {
    const limited = createApp();
    const { doctor } = await clinicWithDoctor();
    for (let i = 0; i < 10; i++) {
      await request(limited)
        .post(`/public/doctors/${doctor.id}/tokens`)
        .send({ patientName: `P${i}`, patientPhone: phone(i) })
        .expect(201);
    }
    const res = await request(limited)
      .post(`/public/doctors/${doctor.id}/tokens`)
      .send({ patientName: 'P10', patientPhone: phone(10) });
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
  });
});
