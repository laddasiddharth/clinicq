import { afterAll, beforeEach, expect, it } from 'vitest';
import { describeDb, resetDb } from '../../../test/db';
import { createClinic, createDoctor } from '../../../test/factories';
import { prisma } from '../../db/prisma';
import { issueToken } from '../tokens/tokens.service';
import { getRecentDurations, loadEstimateContext, peopleAhead } from './queues.estimate';
import { buildSnapshots } from './queues.snapshot';

// Thursday 3 Dec 2026, 09:20 in Asia/Kolkata.
const NOW = new Date('2026-12-03T03:50:00Z');
const minutes = (n: number) => n * 60_000;

describeDb('wait estimate (database side)', () => {
  beforeEach(resetDb);
  afterAll(() => prisma.$disconnect());

  async function doctorWith(opts: Parameters<typeof createDoctor>[2] = { alwaysOpen: true }) {
    const clinic = await createClinic();
    return createDoctor(clinic.id, 'Dr. Rao', opts);
  }

  const take = (doctorId: string, i: number, isPriority = false, now = NOW) =>
    issueToken(
      // Issued as a patient: every test time is inside the doctor's hours.
      {
        doctorId,
        patientName: `Patient ${i}`,
        patientPhone: '',
        source: 'WALKIN',
        isPriority,
      },
      now,
    );

  /** Mark tokens DONE with the given consultation lengths (minutes), ending at NOW. */
  async function finish(queueDayId: string, durations: number[]) {
    let end = NOW.getTime();
    for (const [i, d] of durations.entries()) {
      const tokenNo = 1000 + i;
      await prisma.token.create({
        data: {
          queueDayId,
          tokenNo,
          patientName: `Done ${i}`,
          patientPhone: '',
          source: 'WALKIN',
          status: 'DONE',
          startedAt: new Date(end - minutes(d)),
          calledAt: new Date(end - minutes(d)),
          doneAt: new Date(end),
        },
      });
      end -= minutes(d);
    }
  }

  it('stores the estimate midpoint on each new token', async () => {
    const doctor = await doctorWith(); // default 8 min per patient
    for (let i = 1; i <= 3; i++) await take(doctor.id, i);

    const tokens = await prisma.token.findMany({ orderBy: { tokenNo: 'asc' } });
    // 0 ahead → 0–5 → 3;  1 ahead → 5–10 → 8;  2 ahead (13.6…18.4) → 10–20 → 15
    expect(tokens.map((t) => t.estimatedWaitMin)).toEqual([3, 8, 15]);
  });

  it('a priority token counts only the priority tokens before it', async () => {
    const doctor = await doctorWith();
    for (let i = 1; i <= 3; i++) await take(doctor.id, i);
    const { token } = await take(doctor.id, 4, true);

    const row = await prisma.token.findUniqueOrThrow({ where: { id: token.id } });
    expect(row.estimatedWaitMin).toBe(3); // nobody ahead
    expect(await peopleAhead(prisma, row)).toBe(0);
  });

  it('adds the time until the session starts while nobody has been called', async () => {
    // Session 10:00–13:00 on Thursdays; it is 09:20, so 40 minutes to go.
    const doctor = await doctorWith({
      hours: [{ weekday: 4, startTime: '10:00', endTime: '13:00' }],
    });
    const { token } = await take(doctor.id, 1);
    const row = await prisma.token.findUniqueOrThrow({ where: { id: token.id } });
    expect(row.estimatedWaitMin).toBe(43); // 40–45

    const ctx = await loadEstimateContext(prisma, row.queueDayId, NOW);
    expect(ctx.sessionStartsInMin).toBe(40);

    // Once someone has been called, the offset no longer applies.
    await prisma.queueDay.update({ where: { id: row.queueDayId }, data: { currentTokenNo: 1 } });
    expect((await loadEstimateContext(prisma, row.queueDayId, NOW)).sessionStartsInMin).toBe(0);
  });

  it('uses the rolling average once 3 consultations are done, without outliers', async () => {
    const doctor = await doctorWith();
    const { token } = await take(doctor.id, 1);
    const queueDayId = token.queueDayId;

    await finish(queueDayId, [5, 6]);
    expect((await buildSnapshots(prisma, queueDayId, NOW)).public.avgConsultMinutes).toBe(8);

    await prisma.token.deleteMany({ where: { tokenNo: { gte: 1000 } } });
    await finish(queueDayId, [5, 6, 7, 45]); // 45 > 3 × median → ignored
    expect((await getRecentDurations(prisma, queueDayId)).sort((a, b) => a - b)).toEqual([
      5, 6, 7, 45,
    ]);
    const { staff, public: pub } = await buildSnapshots(prisma, queueDayId, NOW);
    expect(pub.avgConsultMinutes).toBe(6);
    expect(staff.avgConsultMinutes).toBe(6);
    expect((await loadEstimateContext(prisma, queueDayId, NOW)).avgConsultMinutes).toBe(6);
  });

  it('only the 10 latest consultations count', async () => {
    const doctor = await doctorWith();
    const { token } = await take(doctor.id, 1);
    await finish(token.queueDayId, [...Array(10).fill(4), ...Array(5).fill(20)]);
    expect(await getRecentDurations(prisma, token.queueDayId)).toEqual(Array(10).fill(4));
  });

  it('people ahead: the patient with the doctor + waiting tokens called first', async () => {
    const doctor = await doctorWith();
    const ids: string[] = [];
    for (let i = 1; i <= 5; i++) ids.push((await take(doctor.id, i)).token.id);
    // #1 with the doctor, #2 skipped then recalled (goes ahead of #3, #4, #5).
    await prisma.token.update({ where: { id: ids[0] }, data: { status: 'CALLED' } });
    await prisma.token.update({ where: { id: ids[1] }, data: { recalledAt: NOW } });

    const ahead = async (i: number) =>
      peopleAhead(prisma, await prisma.token.findUniqueOrThrow({ where: { id: ids[i]! } }));
    expect(await ahead(0)).toBe(0); // CALLED: not in the line
    expect(await ahead(1)).toBe(1); // only #1 (with the doctor)
    expect(await ahead(2)).toBe(2); // #1 + recalled #2
    expect(await ahead(4)).toBe(4);
  });

  it('the paused flag comes from the queue', async () => {
    const doctor = await doctorWith();
    const { token } = await take(doctor.id, 1);
    await prisma.queueDay.update({ where: { id: token.queueDayId }, data: { status: 'PAUSED' } });
    expect((await loadEstimateContext(prisma, token.queueDayId, NOW)).paused).toBe(true);
  });
});
