import { afterAll, beforeEach, expect, it } from 'vitest';
import { describeDb, resetDb } from '../../test/db';
import { createClinic, createDoctor } from '../../test/factories';
import { prisma } from '../db/prisma';
import { AppError } from '../lib/errors';
import {
  assertDoctorInClinic,
  assertQueueDayInClinic,
  assertTokenInClinic,
  type StaffContext,
} from './scopeClinic';

describeDb('clinic scoping', () => {
  beforeEach(resetDb);
  afterAll(() => prisma.$disconnect());

  /** Two clinics; A has two doctors, B has one; each doctor has a queue day with one token. */
  async function twoClinics() {
    const clinicA = await createClinic('Clinic A');
    const clinicB = await createClinic('Clinic B');
    const doctorA1 = await createDoctor(clinicA.id, 'Dr. A1');
    const doctorA2 = await createDoctor(clinicA.id, 'Dr. A2');
    const doctorB = await createDoctor(clinicB.id, 'Dr. B');

    const date = new Date('2026-12-03T00:00:00Z');
    const makeQueue = async (doctorId: string) => {
      const day = await prisma.queueDay.create({ data: { doctorId, date, lastTokenNo: 1 } });
      const token = await prisma.token.create({
        data: {
          queueDayId: day.id,
          tokenNo: 1,
          patientName: 'Patient',
          patientPhone: '+919876543210',
          source: 'QR',
        },
      });
      return { day, token };
    };

    return {
      clinicA,
      doctorA1,
      doctorA2,
      doctorB,
      a1: await makeQueue(doctorA1.id),
      a2: await makeQueue(doctorA2.id),
      b: await makeQueue(doctorB.id),
    };
  }

  const staff = (clinicId: string, role: StaffContext['role'], doctorId: string | null = null) => ({
    id: 'staff-1',
    clinicId,
    role,
    doctorId,
  });

  async function errorCode(promise: Promise<unknown>) {
    try {
      await promise;
      return 'OK';
    } catch (err) {
      if (err instanceof AppError) return `${err.status} ${err.code}`;
      throw err;
    }
  }

  it('receptionist can load every doctor, queue and token of their own clinic', async () => {
    const w = await twoClinics();
    const reception = staff(w.clinicA.id, 'RECEPTIONIST');

    expect((await assertDoctorInClinic(reception, w.doctorA2.id)).name).toBe('Dr. A2');
    expect((await assertQueueDayInClinic(reception, w.a1.day.id)).doctor.name).toBe('Dr. A1');
    const token = await assertTokenInClinic(reception, w.a2.token.id);
    expect(token.queueDay.doctorId).toBe(w.doctorA2.id);
  });

  it("another clinic's rows look exactly like missing rows: 404, never 403", async () => {
    const w = await twoClinics();
    const owner = staff(w.clinicA.id, 'OWNER');

    // Thunks, not promises: each lookup starts only when it is awaited, so a rejection is
    // never left unhandled while an earlier one is still being checked.
    for (const lookup of [
      () => assertDoctorInClinic(owner, w.doctorB.id),
      () => assertQueueDayInClinic(owner, w.b.day.id),
      () => assertTokenInClinic(owner, w.b.token.id),
      () => assertDoctorInClinic(owner, '00000000-0000-0000-0000-000000000000'),
      () => assertQueueDayInClinic(owner, 'not-a-real-id'),
      () => assertTokenInClinic(owner, 'not-a-real-id'),
    ]) {
      expect(await errorCode(lookup())).toBe('404 NOT_FOUND');
    }
  });

  it('doctor staff can use their own queue but get 403 on a colleague in the same clinic', async () => {
    const w = await twoClinics();
    const drA1 = staff(w.clinicA.id, 'DOCTOR', w.doctorA1.id);

    expect(await errorCode(assertDoctorInClinic(drA1, w.doctorA1.id))).toBe('OK');
    expect(await errorCode(assertQueueDayInClinic(drA1, w.a1.day.id))).toBe('OK');
    expect(await errorCode(assertTokenInClinic(drA1, w.a1.token.id))).toBe('OK');

    expect(await errorCode(assertDoctorInClinic(drA1, w.doctorA2.id))).toBe('403 FORBIDDEN');
    expect(await errorCode(assertQueueDayInClinic(drA1, w.a2.day.id))).toBe('403 FORBIDDEN');
    expect(await errorCode(assertTokenInClinic(drA1, w.a2.token.id))).toBe('403 FORBIDDEN');
  });

  it("doctor staff still get 404 (not 403) for another clinic's rows", async () => {
    const w = await twoClinics();
    const drA1 = staff(w.clinicA.id, 'DOCTOR', w.doctorA1.id);
    expect(await errorCode(assertQueueDayInClinic(drA1, w.b.day.id))).toBe('404 NOT_FOUND');
    expect(await errorCode(assertTokenInClinic(drA1, w.b.token.id))).toBe('404 NOT_FOUND');
  });

  it('works inside a transaction', async () => {
    const w = await twoClinics();
    const reception = staff(w.clinicA.id, 'RECEPTIONIST');
    const day = await prisma.$transaction((tx) =>
      assertQueueDayInClinic(reception, w.a1.day.id, tx),
    );
    expect(day.id).toBe(w.a1.day.id);
  });
});
