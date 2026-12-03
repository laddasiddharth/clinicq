import type { TokenStatus } from '@clinicq/shared';
import { afterAll, beforeEach, expect, it } from 'vitest';
import { describeDb, resetDb } from '../../../test/db';
import { createClinic, createDoctor } from '../../../test/factories';
import { prisma } from '../../db/prisma';
import { closeStaleDays, getOrCreateToday, openToday } from './queues.service';

const IST = 'Asia/Kolkata';
// 2026-12-03 10:00 IST
const NOW = new Date('2026-12-03T04:30:00Z');
const day = (ymd: string) => new Date(`${ymd}T00:00:00Z`);

describeDb('queue days', () => {
  beforeEach(resetDb);
  afterAll(() => prisma.$disconnect());

  async function doctor() {
    const clinic = await createClinic();
    const doc = await createDoctor(clinic.id);
    return { doctorId: doc.id, timezone: IST };
  }

  async function addTokens(queueDayId: string, statuses: TokenStatus[]) {
    for (const [i, status] of statuses.entries()) {
      await prisma.token.create({
        data: {
          queueDayId,
          tokenNo: i + 1,
          patientName: `P${i + 1}`,
          patientPhone: '+919876543210',
          source: 'QR',
          status,
        },
      });
    }
  }

  it("creates today's queue once and returns the same row afterwards", async () => {
    const ref = await doctor();
    const first = await openToday(ref, NOW);
    const second = await openToday(ref, NOW);

    expect(second.id).toBe(first.id);
    expect(first).toMatchObject({
      date: day('2026-12-03'),
      status: 'OPEN',
      currentTokenNo: 0,
      lastTokenNo: 0,
      version: 0,
      createdAt: NOW,
    });
    expect(await prisma.queueDay.count()).toBe(1);
  });

  it('20 concurrent opens create exactly one queue', async () => {
    const ref = await doctor();
    const results = await Promise.all(Array.from({ length: 20 }, () => openToday(ref, NOW)));
    expect(new Set(results.map((r) => r.id)).size).toBe(1);
    expect(await prisma.queueDay.count()).toBe(1);
  });

  it("uses the clinic's date: 00:30 IST is already the next day while UTC is not", async () => {
    const ref = await doctor();
    const q = await openToday(ref, new Date('2026-12-02T19:00:00Z')); // 2026-12-03 00:30 IST
    expect(q.date).toEqual(day('2026-12-03'));
  });

  it('closes yesterday: WAITING/SKIPPED → CANCELLED, CALLED → DONE, queue CLOSED, events written', async () => {
    const ref = await doctor();
    const yesterday = await prisma.queueDay.create({
      data: { doctorId: ref.doctorId, date: day('2026-12-02'), lastTokenNo: 5, version: 7 },
    });
    await addTokens(yesterday.id, ['DONE', 'SKIPPED', 'CALLED', 'WAITING', 'CANCELLED']);

    const today = await openToday(ref, NOW);
    expect(today.id).not.toBe(yesterday.id);

    const closed = await prisma.queueDay.findUniqueOrThrow({ where: { id: yesterday.id } });
    expect(closed).toMatchObject({ status: 'CLOSED', version: 8 });

    const tokens = await prisma.token.findMany({
      where: { queueDayId: yesterday.id },
      orderBy: { tokenNo: 'asc' },
    });
    expect(tokens.map((t) => t.status)).toEqual([
      'DONE',
      'CANCELLED',
      'DONE',
      'CANCELLED',
      'CANCELLED',
    ]);
    // Stored in UTC even though this Postgres may run in Asia/Calcutta.
    expect(tokens[1]?.cancelledAt).toEqual(NOW);
    expect(tokens[2]?.doneAt).toEqual(NOW);
    expect(tokens[3]?.cancelledAt).toEqual(NOW);
    expect(tokens[0]?.doneAt).toBeNull(); // already DONE: untouched

    const events = await prisma.event.findMany({
      where: { queueDayId: yesterday.id },
      orderBy: { type: 'asc' },
    });
    expect(events.map((e) => [e.type, e.fromStatus, e.toStatus])).toEqual(
      expect.arrayContaining([
        ['CANCELLED', 'SKIPPED', 'CANCELLED'],
        ['CANCELLED', 'WAITING', 'CANCELLED'],
        ['DONE', 'CALLED', 'DONE'],
        ['QUEUE_CLOSED', null, null],
      ]),
    );
    expect(events).toHaveLength(4);
    expect(events.every((e) => e.actorStaffId === null)).toBe(true);
    expect(events[0]?.meta).toEqual({ reason: 'day_end' });
  });

  it('cleanup is idempotent and safe when many requests hit it at once', async () => {
    const ref = await doctor();
    const yesterday = await prisma.queueDay.create({
      data: { doctorId: ref.doctorId, date: day('2026-12-02') },
    });
    await addTokens(yesterday.id, ['WAITING', 'WAITING', 'CALLED']);

    await Promise.all(Array.from({ length: 10 }, () => openToday(ref, NOW)));
    await openToday(ref, NOW);

    expect(await prisma.event.count({ where: { queueDayId: yesterday.id } })).toBe(4);
    const closed = await prisma.queueDay.findUniqueOrThrow({ where: { id: yesterday.id } });
    expect(closed.version).toBe(1);
  });

  it("leaves today's queue and other doctors' queues alone", async () => {
    const ref = await doctor();
    const other = await createDoctor((await createClinic()).id, 'Dr. Other');

    const todayQ = await openToday(ref, NOW);
    await addTokens(todayQ.id, ['WAITING', 'CALLED']);
    const othersYesterday = await prisma.queueDay.create({
      data: { doctorId: other.id, date: day('2026-12-02') },
    });
    await addTokens(othersYesterday.id, ['WAITING']);

    await openToday(ref, NOW);

    const todayTokens = await prisma.token.findMany({ where: { queueDayId: todayQ.id } });
    expect(todayTokens.map((t) => t.status).sort()).toEqual(['CALLED', 'WAITING']);
    const otherTokens = await prisma.token.findMany({ where: { queueDayId: othersYesterday.id } });
    expect(otherTokens[0]?.status).toBe('WAITING');
  });

  it('a day already CLOSED by staff but with leftovers gets its tokens cleaned, no second QUEUE_CLOSED', async () => {
    const ref = await doctor();
    const old = await prisma.queueDay.create({
      data: { doctorId: ref.doctorId, date: day('2026-12-01'), status: 'CLOSED' },
    });
    await addTokens(old.id, ['WAITING']);

    const changed = await prisma.$transaction((tx) =>
      closeStaleDays(tx, ref.doctorId, day('2026-12-03'), NOW),
    );
    expect(changed).toBe(1);
    const events = await prisma.event.findMany({ where: { queueDayId: old.id } });
    expect(events.map((e) => e.type)).toEqual(['CANCELLED']);
    const after = await prisma.queueDay.findUniqueOrThrow({ where: { id: old.id } });
    expect(after.version).toBe(1);
  });

  it('getOrCreateToday composes inside a larger transaction', async () => {
    const ref = await doctor();
    const q = await prisma.$transaction(async (tx) => {
      const today = await getOrCreateToday(tx, ref, NOW);
      return tx.queueDay.update({
        where: { id: today.id },
        data: { lastTokenNo: { increment: 1 } },
      });
    });
    expect(q.lastTokenNo).toBe(1);
  });
});
