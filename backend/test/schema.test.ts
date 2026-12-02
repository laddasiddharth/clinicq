import { afterAll, beforeEach, expect, it } from 'vitest';
import { prisma } from '../src/db/prisma';
import { describeDb, resetDb } from './db';

describeDb('database schema', () => {
  beforeEach(resetDb);
  afterAll(() => prisma.$disconnect());

  async function makeQueueDay() {
    const clinic = await prisma.clinic.create({ data: { name: 'Test Clinic', slug: 'test' } });
    const doctor = await prisma.doctor.create({ data: { clinicId: clinic.id, name: 'Dr. Test' } });
    return prisma.queueDay.create({
      data: { doctorId: doctor.id, date: new Date('2026-12-02T00:00:00Z') },
    });
  }

  it('one queue per doctor per date', async () => {
    const day = await makeQueueDay();
    await expect(
      prisma.queueDay.create({ data: { doctorId: day.doctorId, date: day.date } }),
    ).rejects.toThrow();
  });

  it('token numbers are unique within a queue day (safety net for numbering)', async () => {
    const day = await makeQueueDay();
    const token = {
      queueDayId: day.id,
      tokenNo: 1,
      patientName: 'A',
      patientPhone: '+919876543210',
      source: 'QR' as const,
    };
    await prisma.token.create({ data: token });
    await expect(prisma.token.create({ data: { ...token, patientName: 'B' } })).rejects.toThrow();
  });

  it('tables use snake_case names for raw SQL', async () => {
    const day = await makeQueueDay();
    const rows = await prisma.$queryRaw<{ last_token_no: number }[]>`
      UPDATE queue_days SET last_token_no = last_token_no + 1 WHERE id = ${day.id}
      RETURNING last_token_no`;
    expect(rows[0]?.last_token_no).toBe(1);
  });
});
