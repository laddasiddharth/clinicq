import { DEMO_CLINIC_SLUG, DEMO_PASSWORD } from '@clinicq/shared';
import bcrypt from 'bcryptjs';
import { prisma } from '../db/prisma';
import { createDemoClinic, type DemoClinicSummary } from '../demo/demoClinic';
import { clinicPageCache } from '../modules/public/public.service';
import { JOB_LOCKS, type JobResult, withJobLock } from './lock';

/**
 * Nightly at 02:30 Asia/Kolkata when DEMO_RESET=true (D-49): rebuilds the public demo clinic,
 * so whatever visitors did during the day is gone. Other clinics are untouched.
 */
export async function resetDemoClinic(): Promise<JobResult<DemoClinicSummary>> {
  const passwordHash = await bcrypt.hash(DEMO_PASSWORD, 10);
  const old = await prisma.clinic.findUnique({ where: { slug: DEMO_CLINIC_SLUG } });
  const res = await withJobLock(
    JOB_LOCKS.demoReset,
    (tx) => createDemoClinic(tx, { passwordHash, demo: true }),
    { timeoutMs: 300_000 },
  );
  // The cached page (D-46) names the old doctors; other instances' copies expire within 30 s.
  if (res.ran && old) clinicPageCache.forgetClinic(old.id);
  return res;
}

/**
 * At boot with DEMO_RESET=true: build the demo clinic if it doesn't exist yet, so a fresh
 * deployment's landing page works before the first nightly reset (D-49).
 */
export async function ensureDemoClinic(): Promise<JobResult<DemoClinicSummary>> {
  const exists = await prisma.clinic.count({ where: { slug: DEMO_CLINIC_SLUG } });
  return exists ? { ran: false } : resetDemoClinic();
}
