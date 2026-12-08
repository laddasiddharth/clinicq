/**
 * The demo clinic: 2 doctors (with hours), 3 staff, today's queue for Dr. Rao with 20 tokens,
 * and 14 past days of closed queues so /reports has real numbers (D-37). Used by the seed
 * script (dev data) and the nightly demo reset (D-49). Idempotent: deletes the clinic with
 * this slug (cascade) and recreates it. `db` may be a transaction.
 */
import { DEMO_CLINIC_SLUG, DEMO_LOGINS } from '@clinicq/shared';
import type { Prisma, TokenStatus } from '@prisma/client';
import { clinicToday } from '../lib/time';

type Db = Prisma.TransactionClient;

const TZ = 'Asia/Kolkata';
const MIN = 60_000;

const demoEmail = (role: (typeof DEMO_LOGINS)[number]['role']) =>
  DEMO_LOGINS.find((l) => l.role === role)!.email;

export interface DemoClinicOptions {
  /** bcrypt hash every staff account gets. */
  passwordHash: string;
  /**
   * The public demo (D-49): `isDemo` set (staff accounts and clinic details locked) and
   * Dr. Rao open 07:00–22:00 every day. Off: the dev seed's realistic hours.
   */
  demo: boolean;
}

export interface DemoClinicSummary {
  slug: string;
  clinicId: string;
  tokensToday: number;
  pastTokens: number;
}

export async function createDemoClinic(
  db: Db,
  { passwordHash, demo }: DemoClinicOptions,
): Promise<DemoClinicSummary> {
  await db.clinic.deleteMany({ where: { slug: DEMO_CLINIC_SLUG } });

  const clinic = await db.clinic.create({
    data: {
      name: 'Demo Clinic',
      slug: DEMO_CLINIC_SLUG,
      address: 'Hanamkonda, Warangal',
      phone: '+919800000000',
      timezone: TZ,
      isDemo: demo,
    },
  });

  const rao = await db.doctor.create({
    data: {
      clinicId: clinic.id,
      name: 'Dr. Rao',
      specialty: 'General Physician',
      avgConsultMinutes: 8,
      hours: {
        // Demo: open every day, so a visitor can always take a token (D-49).
        create: demo
          ? [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
              weekday,
              startTime: '07:00',
              endTime: '22:00',
            }))
          : [1, 2, 3, 4, 5, 6].flatMap((weekday) => [
              { weekday, startTime: '09:00', endTime: '13:00' },
              { weekday, startTime: '17:00', endTime: '20:00' },
            ]),
      },
    },
  });

  const reddy = await db.doctor.create({
    data: {
      clinicId: clinic.id,
      name: 'Dr. Reddy',
      specialty: 'Paediatrics',
      avgConsultMinutes: 10,
      dailyTokenLimit: 40,
      hours: {
        create: [1, 2, 3, 4, 5].map((weekday) => ({
          weekday,
          startTime: '10:00',
          endTime: '14:00',
        })),
      },
    },
  });

  const [, reception] = await Promise.all([
    db.staff.create({
      data: {
        clinicId: clinic.id,
        name: 'Owner',
        email: demoEmail('OWNER'),
        passwordHash,
        role: 'OWNER',
      },
    }),
    db.staff.create({
      data: {
        clinicId: clinic.id,
        name: 'Reception',
        email: demoEmail('RECEPTIONIST'),
        passwordHash,
        role: 'RECEPTIONIST',
      },
    }),
    db.staff.create({
      data: {
        clinicId: clinic.id,
        name: 'Dr. Rao',
        email: demoEmail('DOCTOR'),
        passwordHash,
        role: 'DOCTOR',
        doctorId: rao.id,
      },
    }),
  ]);

  // Today's queue: 1–8 DONE, 9 SKIPPED, 10 CALLED, 11–20 WAITING, with realistic timestamps.
  const now = Date.now();
  const base = now - 120 * MIN; // tokens issued from 2 hours ago
  const day = await db.queueDay.create({
    data: {
      doctorId: rao.id,
      date: clinicToday(TZ),
      currentTokenNo: 10,
      lastTokenNo: 20,
      version: 20,
    },
  });

  const names = [
    'Ravi Kumar',
    'Sita Devi',
    'Mohammed Arif',
    'Lakshmi P',
    'Suresh Babu',
    'Anjali Sharma',
    'Venkat Rao',
    'Priya Reddy',
    'Kiran Goud',
    'Fatima Begum',
    'Rajesh N',
    'Swathi K',
    'Naveen Kumar',
    'Padma S',
    'Arjun Varma',
    'Meena T',
    'Srinivas M',
    'Divya L',
    'Imran Khan',
    'Kavitha R',
  ];
  const consultMinutes = [7, 9, 6, 11, 8, 7, 10, 8];

  let clock = base + 10 * MIN; // doctor starts 10 min after the first token
  for (let i = 0; i < 20; i++) {
    const tokenNo = i + 1;
    const createdAt = new Date(base + i * 3 * MIN);
    let status: TokenStatus = 'WAITING';
    let calledAt: Date | null = null;
    let doneAt: Date | null = null;
    let skippedAt: Date | null = null;

    if (tokenNo <= 8) {
      status = 'DONE';
      calledAt = new Date(Math.max(clock, createdAt.getTime()));
      doneAt = new Date(calledAt.getTime() + (consultMinutes[i] ?? 8) * MIN);
      clock = doneAt.getTime();
    } else if (tokenNo === 9) {
      status = 'SKIPPED';
      calledAt = new Date(clock);
      skippedAt = new Date(clock + 1 * MIN);
      clock += 1 * MIN;
    } else if (tokenNo === 10) {
      status = 'CALLED';
      calledAt = new Date(Math.min(clock, now));
    }

    const token = await db.token.create({
      data: {
        queueDayId: day.id,
        tokenNo,
        patientName: names[i] ?? `Patient ${tokenNo}`,
        patientPhone: `+9198765${String(43200 + tokenNo).padStart(5, '0')}`,
        phoneVerified: true,
        source: tokenNo % 4 === 0 ? 'WALKIN' : 'QR',
        status,
        createdAt,
        calledAt,
        startedAt: calledAt,
        doneAt,
        skippedAt,
      },
    });

    const events: {
      type: 'CREATED' | 'CALLED' | 'DONE' | 'SKIPPED';
      at: Date;
      from?: TokenStatus;
      to: TokenStatus;
    }[] = [{ type: 'CREATED', at: createdAt, to: 'WAITING' }];
    if (calledAt) events.push({ type: 'CALLED', at: calledAt, from: 'WAITING', to: 'CALLED' });
    if (doneAt) events.push({ type: 'DONE', at: doneAt, from: 'CALLED', to: 'DONE' });
    if (skippedAt) events.push({ type: 'SKIPPED', at: skippedAt, from: 'CALLED', to: 'SKIPPED' });

    await db.event.createMany({
      data: events.map((e) => ({
        tokenId: token.id,
        queueDayId: day.id,
        type: e.type,
        fromStatus: e.from ?? null,
        toStatus: e.to,
        actorStaffId: e.type === 'CREATED' ? null : reception.id,
        at: e.at,
      })),
    });
  }

  const past = await seedHistory(db, [
    {
      id: rao.id,
      weekdays: [1, 2, 3, 4, 5, 6],
      sessions: [
        [9, 13],
        [17, 20],
      ],
      perDay: [18, 32],
      avg: 8,
    },
    { id: reddy.id, weekdays: [1, 2, 3, 4, 5], sessions: [[10, 14]], perDay: [8, 18], avg: 10 },
  ]);

  return { slug: clinic.slug, clinicId: clinic.id, tokensToday: 20, pastTokens: past };
}

/** Small deterministic PRNG (mulberry32), so every seed gives the same history. */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface HistoryDoctor {
  id: string;
  weekdays: number[];
  /** Clinic-local [startHour, endHour) sessions. */
  sessions: [number, number][];
  perDay: [number, number];
  avg: number;
}

/**
 * 14 closed past days: arrivals from 45 min before each session, one doctor seeing them in
 * order, ~8% no-shows (skipped, then cancelled at day end, D-11), ~5% patient cancellations.
 * Tokens carry `estimatedWaitMin` like real ones. Fixture data: no per-step events.
 */
async function seedHistory(db: Db, doctors: HistoryDoctor[]): Promise<number> {
  const rand = random(42);
  const between = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
  const names = ['Ravi', 'Sita', 'Arif', 'Lakshmi', 'Suresh', 'Anjali', 'Venkat', 'Priya', 'Kiran'];
  const today = clinicToday(TZ).getTime();
  let total = 0;

  for (let back = 14; back >= 1; back--) {
    const date = new Date(today - back * 24 * 60 * MIN); // UTC midnight of the local date
    const weekday = date.getUTCDay();
    /** Clinic-local (IST, +05:30) time on `date` as epoch ms. */
    const at = (hour: number, minute = 0) => date.getTime() + (hour * 60 + minute - 330) * MIN;

    for (const doctor of doctors) {
      if (!doctor.weekdays.includes(weekday)) continue;
      const count = between(...doctor.perDay);
      const day = await db.queueDay.create({
        data: {
          doctorId: doctor.id,
          date,
          status: 'CLOSED',
          lastTokenNo: count,
          version: count * 2,
        },
      });

      // Arrivals spread over the sessions, weighted by session length.
      const hours = doctor.sessions.reduce((sum, [a, b]) => sum + (b - a), 0);
      const arrivals: { created: number; session: [number, number] }[] = [];
      for (const session of doctor.sessions) {
        const share = Math.round((count * (session[1] - session[0])) / hours);
        for (let i = 0; i < share; i++) {
          const offset = between(-45, (session[1] - session[0]) * 60 - 30);
          arrivals.push({ created: at(session[0]) + offset * MIN, session });
        }
      }
      arrivals.sort((a, b) => a.created - b.created);

      let clock = 0;
      let currentSession: [number, number] | null = null;
      const rows = arrivals.map((a, i) => {
        if (a.session !== currentSession) {
          currentSession = a.session;
          clock = Math.max(clock, at(a.session[0]) + between(0, 15) * MIN); // doctor arrives
        }
        const ahead = arrivals.filter((o, j) => j < i && o.session === a.session).length;
        const estimate = Math.max(
          0,
          Math.round(ahead * doctor.avg - (a.created - at(a.session[0])) / MIN),
        );
        const roll = rand();
        const createdAt = new Date(a.created);
        const base = {
          queueDayId: day.id,
          tokenNo: i + 1,
          patientName: `${names[i % names.length]} ${String.fromCharCode(65 + (i % 26))}`,
          patientPhone: `+9197000${String(10000 + i).padStart(5, '0')}`,
          phoneVerified: true,
          source: i % 5 === 0 ? ('WALKIN' as const) : ('QR' as const),
          createdAt,
          estimatedWaitMin: Math.round(estimate / 5) * 5,
        };
        if (roll < 0.05) {
          return {
            ...base,
            status: 'CANCELLED' as const,
            cancelledAt: new Date(a.created + between(5, 30) * MIN),
          };
        }
        const calledAt = new Date(Math.max(clock, a.created));
        if (roll < 0.13) {
          clock = calledAt.getTime() + MIN;
          return {
            ...base,
            status: 'CANCELLED' as const,
            calledAt,
            startedAt: calledAt,
            skippedAt: new Date(clock),
            cancelledAt: new Date(at(23, 59)),
          };
        }
        const doneAt = new Date(calledAt.getTime() + between(doctor.avg - 3, doctor.avg + 4) * MIN);
        clock = doneAt.getTime();
        return { ...base, status: 'DONE' as const, calledAt, startedAt: calledAt, doneAt };
      });

      await db.token.createMany({ data: rows });
      await db.queueDay.update({
        where: { id: day.id },
        data: { currentTokenNo: rows.length, lastTokenNo: rows.length },
      });
      total += rows.length;
    }
  }
  return total;
}
