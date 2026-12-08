/**
 * Seed the demo clinic (see src/demo/demoClinic.ts).
 *   npm -w backend run db:seed        dev data; staff password from SEED_PASSWORD in backend/.env
 *   npm -w backend run db:seed:demo   the public demo (D-49): published password, locked
 *                                     accounts, open every day. The backend redoes this
 *                                     nightly when DEMO_RESET=true.
 */
import { DEMO_PASSWORD } from '@clinicq/shared';
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { createDemoClinic } from '../src/demo/demoClinic';

const prisma = new PrismaClient();

async function main() {
  const demo = process.argv.includes('--demo');
  const password = demo ? DEMO_PASSWORD : process.env.SEED_PASSWORD;
  if (!password || password.length < 8) {
    throw new Error('Set SEED_PASSWORD (8+ chars) in backend/.env before seeding.');
  }
  const passwordHash = await bcrypt.hash(password, 10);
  const res = await prisma.$transaction((tx) => createDemoClinic(tx, { passwordHash, demo }), {
    timeout: 300_000,
  });
  console.log(
    `Seeded "${res.slug}"${demo ? ' (public demo, D-49)' : ''}: 2 doctors, 3 staff, ` +
      `${res.tokensToday} tokens today, ${res.pastTokens} tokens over the last 14 days.`,
  );
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
