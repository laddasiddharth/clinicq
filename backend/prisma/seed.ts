/**
 * Seed: 1 clinic, 2 doctors (with hours), 3 staff, today's queue for Dr. Rao with 20 tokens.
 * Idempotent: deletes the demo clinic (cascade) and recreates it.
 * Staff password comes from SEED_PASSWORD in backend/.env.
 */
import { PrismaClient, type TokenStatus } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { clinicToday } from '../src/lib/time';

const prisma = new PrismaClient();
const TZ = 'Asia/Kolkata';
const MIN = 60_000;

async function main() {
  const password = process.env.SEED_PASSWORD;
  if (!password || password.length < 8) {
    throw new Error('Set SEED_PASSWORD (8+ chars) in backend/.env before seeding.');
  }
  const passwordHash = await bcrypt.hash(password, 10);

  await prisma.clinic.deleteMany({ where: { slug: 'demo-clinic' } });

  const clinic = await prisma.clinic.create({
    data: {
      name: 'Demo Clinic',
      slug: 'demo-clinic',
      address: 'Hanamkonda, Warangal',
      phone: '+919800000000',
      timezone: TZ,
    },
  });

  const rao = await prisma.doctor.create({
    data: {
      clinicId: clinic.id,
      name: 'Dr. Rao',
      specialty: 'General Physician',
      avgConsultMinutes: 8,
      hours: {
        create: [1, 2, 3, 4, 5, 6].flatMap((weekday) => [
          { weekday, startTime: '09:00', endTime: '13:00' },
          { weekday, startTime: '17:00', endTime: '20:00' },
        ]),
      },
    },
  });

  await prisma.doctor.create({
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
    prisma.staff.create({
      data: {
        clinicId: clinic.id,
        name: 'Owner',
        email: 'owner@demo.test',
        passwordHash,
        role: 'OWNER',
      },
    }),
    prisma.staff.create({
      data: {
        clinicId: clinic.id,
        name: 'Reception',
        email: 'reception@demo.test',
        passwordHash,
        role: 'RECEPTIONIST',
      },
    }),
    prisma.staff.create({
      data: {
        clinicId: clinic.id,
        name: 'Dr. Rao',
        email: 'dr.rao@demo.test',
        passwordHash,
        role: 'DOCTOR',
        doctorId: rao.id,
      },
    }),
  ]);

  // Today's queue: 1–8 DONE, 9 SKIPPED, 10 CALLED, 11–20 WAITING, with realistic timestamps.
  const now = Date.now();
  const base = now - 120 * MIN; // tokens issued from 2 hours ago
  const day = await prisma.queueDay.create({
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

    const token = await prisma.token.create({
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

    await prisma.event.createMany({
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

  console.log(`Seeded "${clinic.name}" (/c/${clinic.slug}): 2 doctors, 3 staff, 20 tokens today.`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
