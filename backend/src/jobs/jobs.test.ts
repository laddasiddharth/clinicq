import { afterAll, beforeEach, expect, it } from 'vitest';
import { describeDb, resetDb } from '../../test/db';
import { createClinic, createDoctor } from '../../test/factories';
import { prisma } from '../db/prisma';
import { closeStaleQueues } from './closeStaleQueues';
import { JOB_LOCKS, withJobLock } from './lock';
import { runRetention } from './retention';

const DAY = 24 * 60 * 60_000;
/** 00:30 IST on 11 Nov = 19:00 UTC on 10 Nov: past midnight in India, evening in London. */
const NOW = new Date('2026-11-10T19:00:00Z');
const date = (iso: string) => new Date(`${iso}T00:00:00Z`);

let n = 0;
function token(
  queueDayId: string,
  status: 'WAITING' | 'CALLED' | 'SKIPPED' | 'DONE',
  extra: { createdAt?: Date; patientPhone?: string; notifyAddress?: string } = {},
) {
  n++;
  return prisma.token.create({
    data: {
      queueDayId,
      tokenNo: n,
      patientName: `P${n}`,
      patientPhone: extra.patientPhone ?? '+919876543210',
      source: 'QR',
      status,
      createdAt: extra.createdAt,
      notifyChannel: extra.notifyAddress ? 'TELEGRAM' : null,
      notifyAddress: extra.notifyAddress ?? null,
    },
  });
}

describeDb('housekeeping jobs (4.5, D-38)', () => {
  afterAll(async () => {
    await prisma.$disconnect();
  });
  beforeEach(resetDb);

  async function setup() {
    const india = await createClinic('India');
    const london = await prisma.clinic.create({
      data: { name: 'London', slug: `london-${Date.now()}`, timezone: 'Europe/London' },
    });
    const drIn = await createDoctor(india.id, 'Dr. In');
    const drUk = await createDoctor(london.id, 'Dr. Uk');
    const staleIn = await prisma.queueDay.create({
      data: { doctorId: drIn.id, date: date('2026-11-10'), currentTokenNo: 1 },
    });
    const todayIn = await prisma.queueDay.create({
      data: { doctorId: drIn.id, date: date('2026-11-11') },
    });
    const todayUk = await prisma.queueDay.create({
      data: { doctorId: drUk.id, date: date('2026-11-10') },
    });
    const done = await prisma.queueDay.create({
      data: { doctorId: drIn.id, date: date('2026-11-01'), status: 'CLOSED' },
    });
    await token(staleIn.id, 'CALLED');
    await token(staleIn.id, 'WAITING');
    await token(staleIn.id, 'SKIPPED');
    await token(todayIn.id, 'WAITING');
    await token(todayUk.id, 'WAITING');
    await token(done.id, 'DONE');
    return { staleIn, todayIn, todayUk, done };
  }

  it("closes queues of days before each clinic's own today", async () => {
    const q = await setup();
    const res = await closeStaleQueues(NOW);
    expect(res).toEqual({ ran: true, result: { queues: 1 } });

    const stale = await prisma.queueDay.findUniqueOrThrow({
      where: { id: q.staleIn.id },
      include: { tokens: { orderBy: { tokenNo: 'asc' } } },
    });
    expect(stale.status).toBe('CLOSED');
    expect(stale.tokens.map((t) => t.status)).toEqual(['DONE', 'CANCELLED', 'CANCELLED']);
    const events = await prisma.event.findMany({ where: { queueDayId: q.staleIn.id } });
    expect(events.map((e) => e.type).sort()).toEqual([
      'CANCELLED',
      'CANCELLED',
      'DONE',
      'QUEUE_CLOSED',
    ]);

    // India's today and London's (still 10 Nov there) stay open; the closed day is untouched.
    for (const id of [q.todayIn.id, q.todayUk.id]) {
      const day = await prisma.queueDay.findUniqueOrThrow({
        where: { id },
        include: { tokens: true },
      });
      expect(day.status).toBe('OPEN');
      expect(day.tokens[0]!.status).toBe('WAITING');
    }
    expect(await prisma.event.count({ where: { queueDayId: q.done.id } })).toBe(0);

    // Idempotent: nothing left to do, no duplicate events.
    expect(await closeStaleQueues(NOW)).toEqual({ ran: true, result: { queues: 0 } });
    expect(await prisma.event.count({ where: { queueDayId: q.staleIn.id } })).toBe(4);

    // An hour after London's midnight, its day closes too.
    const later = new Date('2026-11-11T01:00:00Z');
    expect(await closeStaleQueues(later)).toEqual({ ran: true, result: { queues: 1 } });
    const uk = await prisma.queueDay.findUniqueOrThrow({ where: { id: q.todayUk.id } });
    expect(uk.status).toBe('CLOSED');
  });

  it('skips the run while another instance holds the lock', async () => {
    await setup();
    let release!: () => void;
    let locked!: () => void;
    const held = new Promise<void>((r) => (locked = r));
    const holder = prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${JOB_LOCKS.closeStaleQueues}::bigint)`;
        locked();
        await new Promise<void>((r) => (release = r));
      },
      { timeout: 20_000 },
    );
    await held;

    expect(await closeStaleQueues(NOW)).toEqual({ ran: false });
    expect(await prisma.event.count()).toBe(0);
    // Other jobs have their own key.
    expect((await runRetention(NOW)).ran).toBe(true);

    release();
    await holder;
    expect(await closeStaleQueues(NOW)).toEqual({ ran: true, result: { queues: 1 } });
  });

  it('two instances at once close each queue once', async () => {
    await setup();
    const runs = await Promise.all([closeStaleQueues(NOW), closeStaleQueues(NOW)]);
    const closed = runs.reduce((sum, r) => sum + (r.ran ? r.result.queues : 0), 0);
    expect(closed).toBe(1);
    expect(await prisma.event.count({ where: { type: 'QUEUE_CLOSED' } })).toBe(1);
  });

  it('the lock is released after a failed run', async () => {
    await expect(
      withJobLock(JOB_LOCKS.retention, async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect((await runRetention(NOW)).ran).toBe(true);
  });

  it('retention redacts phones and Telegram ids after 90 days and drops old OTP rows', async () => {
    const clinic = await createClinic();
    const doctor = await createDoctor(clinic.id);
    const day = await prisma.queueDay.create({
      data: { doctorId: doctor.id, date: date('2026-08-01'), status: 'CLOSED' },
    });
    const old = await token(day.id, 'DONE', {
      createdAt: new Date(NOW.getTime() - 91 * DAY),
      notifyAddress: '123456',
    });
    const noPhone = await token(day.id, 'DONE', {
      createdAt: new Date(NOW.getTime() - 91 * DAY),
      patientPhone: '',
    });
    const recent = await token(day.id, 'DONE', { createdAt: new Date(NOW.getTime() - 89 * DAY) });
    const otp = (hoursAgo: number) =>
      prisma.otpRequest.create({
        data: {
          phone: '+919876543210',
          codeHash: 'x',
          expiresAt: NOW,
          createdAt: new Date(NOW.getTime() - hoursAgo * 60 * 60_000),
        },
      });
    const oldOtp = await otp(25);
    const freshOtp = await otp(23);

    const res = await runRetention(NOW);
    expect(res).toEqual({ ran: true, result: { tokensRedacted: 1, otpRequestsDeleted: 1 } });

    const after = await prisma.token.findMany({ orderBy: { tokenNo: 'asc' } });
    const byId = new Map(after.map((t) => [t.id, t]));
    expect(byId.get(old.id)).toMatchObject({
      patientPhone: 'redacted',
      notifyAddress: null,
      notifyChannel: null,
      status: 'DONE',
      patientName: old.patientName,
    });
    expect(byId.get(noPhone.id)!.patientPhone).toBe('');
    expect(byId.get(recent.id)!.patientPhone).toBe('+919876543210');
    expect(await prisma.otpRequest.findUnique({ where: { id: oldOtp.id } })).toBeNull();
    expect(await prisma.otpRequest.findUnique({ where: { id: freshOtp.id } })).not.toBeNull();

    // A second night changes nothing.
    expect(await runRetention(NOW)).toEqual({
      ran: true,
      result: { tokensRedacted: 0, otpRequestsDeleted: 0 },
    });
  });
});
