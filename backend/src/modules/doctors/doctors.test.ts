import type {
  DoctorHoursResponse,
  StaffDoctor,
  StaffQueueSnapshot,
  TokenView,
  WalkInResponse,
} from '@clinicq/shared';
import request from 'supertest';
import { afterAll, beforeEach, expect, it } from 'vitest';
import { describeDb, resetDb } from '../../../test/db';
import { createClinic, createDoctor, createStaff } from '../../../test/factories';
import { loginAs } from '../../../test/http';
import { createApp } from '../../app';
import { prisma } from '../../db/prisma';

describeDb('doctor admin (4.2, D-36)', () => {
  const app = createApp({ rateLimits: { enabled: false } });

  afterAll(async () => {
    await prisma.$disconnect();
  });
  beforeEach(resetDb);

  async function clinicWithStaff() {
    const clinic = await createClinic();
    const doctor = await createDoctor(clinic.id, 'Dr. Rao', { alwaysOpen: true });
    const owner = await createStaff(clinic.id, 'OWNER');
    const receptionist = await createStaff(clinic.id, 'RECEPTIONIST');
    const doctorStaff = await createStaff(clinic.id, 'DOCTOR', { doctorId: doctor.id });
    return {
      clinic,
      doctor,
      owner: await loginAs(app, owner.email),
      desk: await loginAs(app, receptionist.email),
      doc: await loginAs(app, doctorStaff.email),
    };
  }

  it('owner adds, edits and deactivates doctors', async () => {
    const { owner } = await clinicWithStaff();

    const created = await owner
      .post('/doctors')
      .send({ name: ' Dr. Mehta ', specialty: 'Paediatrics', dailyTokenLimit: '40' });
    expect(created.status).toBe(201);
    const doctor = created.body.doctor as StaffDoctor;
    expect(doctor).toMatchObject({
      name: 'Dr. Mehta',
      specialty: 'Paediatrics',
      dailyTokenLimit: 40,
      avgConsultMinutes: 8,
      isActive: true,
      hasHours: false,
      todayStatus: null,
    });

    const edited = await owner
      .patch(`/doctors/${doctor.id}`)
      .send({ specialty: '', avgConsultMinutes: 12 });
    expect(edited.status).toBe(200);
    expect(edited.body.doctor).toMatchObject({ specialty: null, avgConsultMinutes: 12 });

    const removed = await owner.delete(`/doctors/${doctor.id}`);
    expect(removed.body.doctor.isActive).toBe(false);
    expect(await prisma.doctor.count({ where: { id: doctor.id } })).toBe(1); // soft delete

    const reactivated = await owner.patch(`/doctors/${doctor.id}`).send({ isActive: true });
    expect(reactivated.body.doctor.isActive).toBe(true);

    const list = (await owner.get('/doctors')).body.doctors as StaffDoctor[];
    expect(list.map((d) => d.name)).toEqual(['Dr. Mehta', 'Dr. Rao']);
  });

  it('validates doctor fields', async () => {
    const { owner, doctor } = await clinicWithStaff();
    for (const body of [
      { name: 'X' },
      { name: 'Dr. Ok', dailyTokenLimit: 0 },
      { name: 'Dr. Ok', dailyTokenLimit: 501 },
      { name: 'Dr. Ok', avgConsultMinutes: 2.5 },
      { name: 'Dr. Ok', avgConsultMinutes: 121 },
    ]) {
      const res = await owner.post('/doctors').send(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    expect((await owner.patch(`/doctors/${doctor.id}`).send({ isActive: 'no' })).status).toBe(400);
  });

  it('only the owner manages doctors and hours', async () => {
    const { desk, doc, doctor } = await clinicWithStaff();
    for (const agent of [desk, doc]) {
      const results = await Promise.all([
        agent.post('/doctors').send({ name: 'Dr. New' }),
        agent.patch(`/doctors/${doctor.id}`).send({ name: 'Dr. Renamed' }),
        agent.delete(`/doctors/${doctor.id}`),
        agent.get(`/doctors/${doctor.id}/hours`),
        agent.put(`/doctors/${doctor.id}/hours`).send({ hours: [] }),
      ]);
      expect(results.map((r) => r.status)).toEqual([403, 403, 403, 403, 403]);
    }
    expect(await prisma.doctor.count()).toBe(1);
  });

  it('replaces the weekly hours', async () => {
    const { owner, doctor } = await clinicWithStaff();
    const hours = [
      { weekday: 1, startTime: '17:00', endTime: '20:00' },
      { weekday: 1, startTime: '09:00', endTime: '13:00' },
      { weekday: 3, startTime: '13:00', endTime: '14:00' },
      { weekday: 3, startTime: '10:00', endTime: '13:00' }, // touching is fine
    ];
    const put = await owner.put(`/doctors/${doctor.id}/hours`).send({ hours });
    expect(put.status).toBe(200);
    expect((put.body as DoctorHoursResponse).hours).toEqual([
      { weekday: 1, startTime: '09:00', endTime: '13:00' },
      { weekday: 1, startTime: '17:00', endTime: '20:00' },
      { weekday: 3, startTime: '10:00', endTime: '13:00' },
      { weekday: 3, startTime: '13:00', endTime: '14:00' },
    ]);
    expect(await prisma.doctorHours.count({ where: { doctorId: doctor.id } })).toBe(4);

    const cleared = await owner.put(`/doctors/${doctor.id}/hours`).send({ hours: [] });
    expect(cleared.body.hours).toEqual([]);
    const list = (await owner.get('/doctors')).body.doctors as StaffDoctor[];
    expect(list[0]!.hasHours).toBe(false);
  });

  it('rejects bad hours without touching the saved week', async () => {
    const { owner, doctor } = await clinicWithStaff();
    const bad = [
      [{ weekday: 1, startTime: '13:00', endTime: '09:00' }], // start after end
      [{ weekday: 1, startTime: '09:00', endTime: '09:00' }], // empty
      [{ weekday: 1, startTime: '9:00', endTime: '13:00' }], // not HH:MM
      [{ weekday: 7, startTime: '09:00', endTime: '13:00' }], // no such day
      [
        { weekday: 2, startTime: '09:00', endTime: '13:00' },
        { weekday: 2, startTime: '12:00', endTime: '15:00' }, // overlap
      ],
      [
        { weekday: 2, startTime: '08:00', endTime: '09:00' },
        { weekday: 2, startTime: '10:00', endTime: '11:00' },
        { weekday: 2, startTime: '12:00', endTime: '13:00' }, // third session
      ],
    ];
    for (const hours of bad) {
      const res = await owner.put(`/doctors/${doctor.id}/hours`).send({ hours });
      expect(res.status, JSON.stringify(hours)).toBe(400);
    }
    expect(await prisma.doctorHours.count({ where: { doctorId: doctor.id } })).toBe(7);
  });

  it('absent today closes the queue, cancels waiting tokens and tells patients', async () => {
    const { owner, desk, doc, doctor } = await clinicWithStaff();
    const walkIn = await desk.post(`/doctors/${doctor.id}/tokens`).send({ patientName: 'Asha' });
    const token = (walkIn.body as WalkInResponse).token;

    expect((await doc.post(`/doctors/${doctor.id}/absent`)).status).toBe(403);

    const res = await desk.post(`/doctors/${doctor.id}/absent`);
    expect(res.status).toBe(200);
    const snapshot = res.body as StaffQueueSnapshot;
    expect(snapshot.status).toBe('CLOSED');
    expect(snapshot.undoable?.label).toBe('Absent today');

    const view = (await request(app).get(`/public/tokens/${token.id}`)).body as TokenView;
    expect(view.status).toBe('CANCELLED');
    expect(view.message).toBe('Doctor unavailable today, please contact the clinic.');

    // Hidden from the patient page; listed as closed for staff.
    const clinicPage = await request(app).get(
      `/public/clinics/${(await prisma.clinic.findFirstOrThrow()).slug}`,
    );
    expect(clinicPage.body.doctors).toEqual([]);
    const list = (await owner.get('/doctors')).body.doctors as StaffDoctor[];
    expect(list[0]!.todayStatus).toBe('CLOSED');

    // Idempotent: a second tap changes nothing.
    const versionBefore = snapshot.version;
    const again = await owner.post(`/doctors/${doctor.id}/absent`);
    expect(again.status).toBe(200);
    expect(again.body.version).toBe(versionBefore);
  });

  it('absent today works before the queue exists, and Undo reopens it', async () => {
    const { desk, doctor } = await clinicWithStaff();
    const res = await desk.post(`/doctors/${doctor.id}/absent`);
    expect(res.status).toBe(200);
    const snapshot = res.body as StaffQueueSnapshot;
    expect(snapshot.status).toBe('CLOSED');

    const undo = await desk
      .post(`/queues/${snapshot.queueDayId}/undo`)
      .send({ expectedVersion: snapshot.version, eventId: snapshot.undoable!.eventId });
    expect(undo.status).toBe(200);
    expect(undo.body.status).toBe('OPEN');
  });

  it('absent today is refused once a patient has been called', async () => {
    const { desk, doctor } = await clinicWithStaff();
    const walkIn = await desk.post(`/doctors/${doctor.id}/tokens`).send({ patientName: 'Asha' });
    const { snapshot } = walkIn.body as WalkInResponse;
    const next = await desk
      .post(`/queues/${snapshot.queueDayId}/next`)
      .send({ expectedVersion: snapshot.version });
    expect(next.status).toBe(200);

    const res = await desk.post(`/doctors/${doctor.id}/absent`);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INVALID_STATE');
  });
});
