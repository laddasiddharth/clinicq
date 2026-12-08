/**
 * Empties the test database and creates what the end-to-end test needs (5.4, D-48): one clinic,
 * one doctor open all day every day, one receptionist. Values come from e2e/fixture.json.
 * Run by the Playwright config before the backend starts; refuses any database but the test one.
 */
import { readFileSync } from 'node:fs';
import bcrypt from 'bcryptjs';
import { prisma } from '../src/db/prisma';

interface Fixture {
  clinic: { name: string; slug: string };
  doctor: { name: string };
  reception: { email: string; password: string };
}

const fixture = JSON.parse(
  readFileSync(new URL('../../e2e/fixture.json', import.meta.url), 'utf8'),
) as Fixture;

if (process.env.NODE_ENV !== 'test' || !process.env.DATABASE_URL_TEST) {
  throw new Error('e2e-seed runs only with NODE_ENV=test and DATABASE_URL_TEST set');
}
if (process.env.DATABASE_URL !== process.env.DATABASE_URL_TEST) {
  throw new Error('e2e-seed empties the database: DATABASE_URL must be DATABASE_URL_TEST');
}

const tables = await prisma.$queryRaw<{ tablename: string }[]>`
  SELECT tablename FROM pg_tables
  WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
if (tables.length > 0) {
  const list = tables.map((t) => `"public"."${t.tablename}"`).join(', ');
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`);
}

const clinic = await prisma.clinic.create({ data: fixture.clinic });
await prisma.doctor.create({
  data: {
    clinicId: clinic.id,
    name: fixture.doctor.name,
    hours: {
      create: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
        weekday,
        startTime: '00:00',
        endTime: '23:59',
      })),
    },
  },
});
await prisma.staff.create({
  data: {
    clinicId: clinic.id,
    name: 'Reception',
    email: fixture.reception.email,
    passwordHash: await bcrypt.hash(fixture.reception.password, 4),
    role: 'RECEPTIONIST',
  },
});
await prisma.$disconnect();
console.log(`e2e-seed: /c/${clinic.slug} ready`);
