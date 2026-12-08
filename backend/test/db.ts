import { describe } from 'vitest';
import { prisma } from '../src/db/prisma';
import { clinicPageCache } from '../src/modules/public/public.service';

/** DB tests run only when DATABASE_URL_TEST is set (always in CI). */
export const hasTestDb = Boolean(process.env.DATABASE_URL_TEST);
export const describeDb = hasTestDb ? describe : describe.skip;

/** Empty every table. Call in `beforeEach` of DB tests. */
export async function resetDb() {
  clinicPageCache.clear(); // cached clinic pages would outlive the rows (D-46)
  const tables = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables
    WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  if (tables.length === 0) return;
  const list = tables.map((t) => `"public"."${t.tablename}"`).join(', ');
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`);
}
