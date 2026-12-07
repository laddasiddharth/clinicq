import type { ReportsResponse } from '@clinicq/shared';
import { afterAll, beforeEach, expect, it } from 'vitest';
import { describeDb, resetDb } from '../../../test/db';
import { createClinic, createDoctor, createStaff } from '../../../test/factories';
import { loginAs } from '../../../test/http';
import { createApp } from '../../app';
import { prisma } from '../../db/prisma';

const MIN = 60_000;
/** A clinic-local (IST, +05:30) wall time as a UTC Date. */
const ist = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00+05:30`);

describeDb('reports (4.4, D-37)', () => {
  const app = createApp({ rateLimits: { enabled: false } });

  afterAll(async () => {
    await prisma.$disconnect();
  });
  beforeEach(resetDb);

  let n = 0;
  async function token(
    queueDayId: string,
    t: {
      created: Date;
      status: 'WAITING' | 'CALLED' | 'DONE' | 'SKIPPED' | 'CANCELLED';
      waitMin?: number; // called this long after creation
      consultMin?: number; // done this long after the call
      skipped?: boolean;
      estimate?: number;
    },
  ) {
    const calledAt =
      t.waitMin !== undefined ? new Date(t.created.getTime() + t.waitMin * MIN) : null;
    n++;
    return prisma.token.create({
      data: {
        queueDayId,
        tokenNo: n,
        patientName: `Secret Patient ${n}`,
        patientPhone: '+919876543210',
        source: 'QR',
        status: t.status,
        createdAt: t.created,
        calledAt,
        startedAt: calledAt,
        doneAt:
          calledAt && t.consultMin !== undefined
            ? new Date(calledAt.getTime() + t.consultMin * MIN)
            : null,
        skippedAt: t.skipped && calledAt ? new Date(calledAt.getTime() + MIN) : null,
        cancelledAt: t.status === 'CANCELLED' ? ist('2026-11-30', '23:59') : null,
        estimatedWaitMin: t.estimate ?? null,
      },
    });
  }

  const day = (doctorId: string, date: string) =>
    prisma.queueDay.create({
      data: { doctorId, date: new Date(`${date}T00:00:00Z`), status: 'CLOSED' },
    });

  /**
   * Nov 1: Dr. A — #1 done (wait 20, consult 10, est 15), #2 done (wait 30, consult 6, est 40),
   *        #3 skipped then cancelled at day end (wait 40), #4 cancelled by the patient;
   *        Dr. B — #6 done (wait 5, consult 5, no estimate) at 18:00.
   * Nov 2: Dr. A — #5 still SKIPPED (wait 10) at 10:00.
   * Nov 3: nothing. Another clinic has a token on Nov 1 that must not count.
   */
  async function seed() {
    const clinic = await createClinic();
    const drA = await createDoctor(clinic.id, 'Dr. A');
    const drB = await createDoctor(clinic.id, 'Dr. B');
    const a1 = await day(drA.id, '2026-11-01');
    const a2 = await day(drA.id, '2026-11-02');
    const b1 = await day(drB.id, '2026-11-01');
    const d = '2026-11-01';
    await token(a1.id, {
      created: ist(d, '09:00'),
      status: 'DONE',
      waitMin: 20,
      consultMin: 10,
      estimate: 15,
    });
    await token(a1.id, {
      created: ist(d, '09:10'),
      status: 'DONE',
      waitMin: 30,
      consultMin: 6,
      estimate: 40,
    });
    await token(a1.id, {
      created: ist(d, '09:20'),
      status: 'CANCELLED',
      waitMin: 40,
      skipped: true,
    });
    await token(a1.id, { created: ist(d, '09:30'), status: 'CANCELLED' });
    await token(a2.id, {
      created: ist('2026-11-02', '10:00'),
      status: 'SKIPPED',
      waitMin: 10,
      skipped: true,
    });
    await token(b1.id, { created: ist(d, '18:00'), status: 'DONE', waitMin: 5, consultMin: 5 });

    const other = await createClinic('Other');
    const otherDr = await createDoctor(other.id, 'Dr. Other');
    const o1 = await day(otherDr.id, d);
    await token(o1.id, { created: ist(d, '09:00'), status: 'DONE', waitMin: 99, consultMin: 99 });

    const owner = await loginAs(app, (await createStaff(clinic.id, 'OWNER')).email);
    return { clinic, drA, drB, otherDr, owner };
  }

  const q = (from: string, to: string, doctorId?: string) =>
    `/clinics/me/reports?from=${from}&to=${to}${doctorId ? `&doctorId=${doctorId}` : ''}`;

  it('aggregates days, peak hours and totals for my clinic', async () => {
    const { owner } = await seed();
    const res = await owner.get(q('2026-11-01', '2026-11-03'));
    expect(res.status).toBe(200);
    const body = res.body as ReportsResponse;

    expect(body.days).toEqual([
      {
        date: '2026-11-01',
        served: 3,
        noShows: 1,
        cancelled: 1,
        avgWaitMin: 23.8,
        avgConsultMin: 7,
      },
      {
        date: '2026-11-02',
        served: 0,
        noShows: 1,
        cancelled: 0,
        avgWaitMin: 10,
        avgConsultMin: null,
      },
      {
        date: '2026-11-03',
        served: 0,
        noShows: 0,
        cancelled: 0,
        avgWaitMin: null,
        avgConsultMin: null,
      },
    ]);
    expect(body.totals).toEqual({
      served: 3,
      noShows: 2,
      cancelled: 1,
      noShowRate: 0.4,
      avgWaitMin: 21, // (20 + 30 + 40 + 10 + 5) / 5
      avgConsultMin: 7, // (10 + 6 + 5) / 3
      estimateErrorMin: 7.5, // (|15 − 20| + |40 − 30|) / 2
    });
    expect(body.peakHours).toHaveLength(24);
    const busy = body.peakHours.filter((h) => h.tokens > 0);
    expect(busy).toEqual([
      { hour: 9, tokens: 4 },
      { hour: 10, tokens: 1 },
      { hour: 18, tokens: 1 },
    ]);
  });

  it('filters by doctor', async () => {
    const { owner, drB } = await seed();
    const body = (await owner.get(q('2026-11-01', '2026-11-03', drB.id))).body as ReportsResponse;
    expect(body.range.doctorId).toBe(drB.id);
    expect(body.totals).toMatchObject({
      served: 1,
      noShows: 0,
      avgWaitMin: 5,
      estimateErrorMin: null,
    });
    expect(body.totals.noShowRate).toBe(0);
  });

  it('never contains names, phones or token ids', async () => {
    const { owner } = await seed();
    const text = JSON.stringify((await owner.get(q('2026-11-01', '2026-11-03'))).body);
    expect(text).not.toContain('Secret Patient');
    expect(text).not.toContain('9876543210');
    for (const { id } of await prisma.token.findMany({ select: { id: true } })) {
      expect(text).not.toContain(id);
    }
  });

  it('an empty range gives zeros and nulls', async () => {
    const { owner } = await seed();
    const body = (await owner.get(q('2026-10-01', '2026-10-02'))).body as ReportsResponse;
    expect(body.days.map((d) => d.served)).toEqual([0, 0]);
    expect(body.totals).toEqual({
      served: 0,
      noShows: 0,
      cancelled: 0,
      noShowRate: null,
      avgWaitMin: null,
      avgConsultMin: null,
      estimateErrorMin: null,
    });
  });

  it('validates the range and the doctor', async () => {
    const { owner, otherDr, clinic } = await seed();
    const cases = [
      '/clinics/me/reports',
      q('2026-11-03', '2026-11-01'), // reversed
      q('2026-02-30', '2026-03-01'), // not a date
      q('2025-01-01', '2026-11-01'), // > 366 days
      q('2026-11-01', '2999-01-01'), // after today
      q('2026-11-01', '2026-11-03', 'not-a-uuid'),
    ];
    for (const path of cases) {
      const res = await owner.get(path);
      expect(res.status, path).toBe(400);
    }
    // Another clinic's doctor looks like no doctor at all.
    expect((await owner.get(q('2026-11-01', '2026-11-03', otherDr.id))).status).toBe(404);

    const desk = await loginAs(app, (await createStaff(clinic.id, 'RECEPTIONIST')).email);
    expect((await desk.get(q('2026-11-01', '2026-11-03'))).status).toBe(403);
  });
});
