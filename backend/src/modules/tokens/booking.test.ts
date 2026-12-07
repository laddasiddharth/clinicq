/**
 * Booking ahead (4.7, D-40) beyond issuing: the token page, "Find my token", alerts, Telegram
 * linking and reports. Issuing rules live in tokens.test.ts.
 */
import { afterAll, beforeEach, expect, it } from 'vitest';
import { describeDb, resetDb } from '../../../test/db';
import { createClinic, createDoctor } from '../../../test/factories';
import { prisma } from '../../db/prisma';
import { checkAlmostTurn } from '../../notifications/triggers';
import { handleTelegramUpdate } from '../../notifications/telegram.bot';
import { findTokensForPhone, getPublicClinic, getTokenView } from '../public/public.service';
import { getReport } from '../reports/reports.service';
import { issueToken } from './tokens.service';

const PHONE = '+919876543210';
/** Thursday and Friday 9 am – 1 pm (2026-12-03 is a Thursday). */
const HOURS = [
  { weekday: 4, startTime: '09:00', endTime: '13:00' },
  { weekday: 5, startTime: '09:00', endTime: '13:00' },
];
const THU_AFTERNOON = new Date('2026-12-03T14:00:00+05:30');
const FRI_MORNING = new Date('2026-12-04T09:30:00+05:30');

describeDb('booking ahead (4.7, D-40)', () => {
  beforeEach(resetDb);
  afterAll(() => prisma.$disconnect());

  async function setup() {
    const clinic = await createClinic('Sunrise Clinic');
    const doctor = await createDoctor(clinic.id, 'Dr. Rao', { hours: HOURS });
    const book = (patientName: string, phone = PHONE) =>
      issueToken(
        { doctorId: doctor.id, patientName, patientPhone: phone, source: 'QR', day: 'tomorrow' },
        THU_AFTERNOON,
      );
    return { clinic, doctor, book };
  }

  it("the clinic page says when each doctor starts tomorrow (null = can't book)", async () => {
    const { clinic, doctor } = await setup();
    const thu = await getPublicClinic(clinic.slug, THU_AFTERNOON);
    expect(thu.doctors[0]).toMatchObject({
      id: doctor.id,
      isOpenNow: false,
      closedReason: 'CLOSED',
      tomorrowStartsAt: '2026-12-04T03:30:00.000Z', // Fri 9:00 IST
    });
    const fri = await getPublicClinic(clinic.slug, new Date('2026-12-04T14:00:00+05:30'));
    expect(fri.doctors[0]!.tomorrowStartsAt).toBeNull(); // no Saturday session
  });

  it('the token page shows the booking until the day, then the live line', async () => {
    const { book } = await setup();
    const first = await book('Ravi');
    const second = await book('Sita');

    const tonight = await getTokenView(second.token.id, THU_AFTERNOON);
    expect(tonight).toMatchObject({
      tokenNo: 2,
      status: 'WAITING',
      date: '2026-12-04',
      isFuture: true,
      startsAt: '2026-12-04T03:30:00.000Z',
      peopleAhead: 0,
      estimate: null,
      message: null,
    });

    const onTheDay = await getTokenView(second.token.id, FRI_MORNING);
    expect(onTheDay).toMatchObject({ isFuture: false, startsAt: null, peopleAhead: 1 });
    expect(onTheDay.estimate).not.toBeNull();

    // A cancelled booking says so.
    await prisma.token.update({ where: { id: first.token.id }, data: { status: 'CANCELLED' } });
    expect((await getTokenView(first.token.id, THU_AFTERNOON)).message).toBe(
      'This booking was cancelled.',
    );
  });

  it("'Find my token' lists today's tokens, then tomorrow's bookings", async () => {
    const { clinic, doctor, book } = await setup();
    const booked = await book('Ravi');
    const now = new Date('2026-12-03T10:00:00+05:30');
    const today = await issueToken(
      { doctorId: doctor.id, patientName: 'Ravi', patientPhone: PHONE, source: 'QR' },
      now,
    );
    const found = await findTokensForPhone(clinic.slug, PHONE, now);
    expect(found.tokens.map((t) => [t.id, t.isFuture])).toEqual([
      [today.token.id, false],
      [booked.token.id, true],
    ]);
  });

  it("'almost your turn' never fires for tomorrow's queue", async () => {
    const { book } = await setup();
    const a = await book('Ravi');
    await book('Sita', '+919811111111');
    // Clear the "joined at the front" mark (D-31) so only the date rule can hold it back.
    await prisma.token.updateMany({ data: { notifiedAt: null } });

    const enqueued: string[] = [];
    const enqueue = (job: { tokenId: string }) => void enqueued.push(job.tokenId);
    expect(await checkAlmostTurn(a.token.queueDayId, { enqueue, now: THU_AFTERNOON })).toEqual([]);
    expect(enqueued).toEqual([]);

    const onTheDay = await checkAlmostTurn(a.token.queueDayId, { enqueue, now: FRI_MORNING });
    expect(onTheDay).toHaveLength(2);
  });

  it('Telegram links a booking and promises the alert for tomorrow', async () => {
    const { doctor } = await setup();
    // Real clock here (the bot reads it): book for the real tomorrow with an every-day doctor.
    const everyDay = await prisma.doctor.update({
      where: { id: doctor.id },
      data: {
        hours: {
          deleteMany: {},
          create: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
            weekday,
            startTime: '00:00',
            endTime: '23:59',
          })),
        },
      },
    });
    const booked = await issueToken({
      doctorId: everyDay.id,
      patientName: 'Ravi',
      patientPhone: PHONE,
      source: 'QR',
      day: 'tomorrow',
    });
    const replies: string[] = [];
    await handleTelegramUpdate(
      {
        update_id: 1,
        message: {
          message_id: 1,
          text: `/start ${booked.token.id}`,
          chat: { id: 7, type: 'private' },
        },
      },
      { reply: async (_chat, text) => void replies.push(text) },
    );
    expect(replies).toEqual([
      "Token 1, Dr. Rao: booked for tomorrow and linked. I'll message you here tomorrow when it's almost your turn. Send /stop to turn alerts off.",
    ]);
    const t = await prisma.token.findUniqueOrThrow({ where: { id: booked.token.id } });
    expect(t.notifyAddress).toBe('7');
  });

  it('reports count bookings as seen but leave them out of waits and peak hours', async () => {
    const { clinic, doctor, book } = await setup();
    const booked = await book('Ravi');
    const walkIn = await issueToken(
      { doctorId: doctor.id, patientName: 'Sita', patientPhone: '+919811111111', source: 'QR' },
      FRI_MORNING,
    );
    // Both seen on Friday: the walk-in waited 10 min, the booking "waited" since Thursday.
    const calledAt = new Date('2026-12-04T09:40:00+05:30');
    const doneAt = new Date('2026-12-04T09:50:00+05:30');
    for (const id of [booked.token.id, walkIn.token.id]) {
      await prisma.token.update({
        where: { id },
        data: { status: 'DONE', calledAt, startedAt: calledAt, doneAt },
      });
    }

    const report = await getReport(
      clinic.id,
      { from: '2026-12-03', to: '2026-12-04' },
      new Date('2026-12-05T12:00:00+05:30'),
    );
    expect(report.totals).toMatchObject({ served: 2, avgWaitMin: 10, avgConsultMin: 10 });
    const busy = report.peakHours.filter((h) => h.tokens > 0);
    expect(busy).toEqual([{ hour: 9, tokens: 1 }]); // not the 2 pm booking
  });
});
