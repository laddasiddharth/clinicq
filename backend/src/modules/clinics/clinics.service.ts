import {
  type ClinicMeResponse,
  type RegisterClinicInput,
  type UpdateClinicInput,
  SLUG_MAX,
  slugify,
  slugWithSuffix,
} from '@clinicq/shared';
import { Prisma } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { prisma, type Tx } from '../../db/prisma';
import { AppError, notFound } from '../../lib/errors';

const slugTaken = () =>
  new AppError('SLUG_TAKEN', 409, 'That link is already used by another clinic. Try another.');
const emailTaken = () =>
  new AppError('EMAIL_TAKEN', 409, 'An account with this email already exists. Log in instead.');

/** Which unique column a P2002 hit, or null for any other error. */
function uniqueViolation(err: unknown): 'slug' | 'email' | 'other' | null {
  if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== 'P2002') return null;
  const target = JSON.stringify(err.meta?.target ?? '');
  if (target.includes('slug')) return 'slug';
  if (target.includes('email')) return 'email';
  return 'other';
}

/** First of `base`, `base-2`, `base-3`, … that no clinic uses yet (D-35). */
async function freeSlug(tx: Tx, base: string): Promise<string> {
  // Suffixes can shorten a long base, so match on a prefix every candidate shares.
  const prefix = base.slice(0, SLUG_MAX - 6);
  const rows = await tx.clinic.findMany({
    where: { slug: { startsWith: prefix } },
    select: { slug: true },
  });
  const taken = new Set(rows.map((r) => r.slug));
  for (let n = 1; ; n++) {
    const candidate = slugWithSuffix(base, n);
    if (!taken.has(candidate)) return candidate;
  }
}

/** A concurrent signup can take the slug we picked between our read and insert: try again. */
const SLUG_RETRIES = 5;

/**
 * Creates a clinic and its OWNER in one transaction (Phase 4.1, D-35). Returns the owner's id.
 * - No slug given → slugify(name), suffixed `-2`, `-3`… on conflict.
 * - Slug given → used as-is; 409 SLUG_TAKEN if another clinic has it.
 * - Email already registered (any clinic) → 409 EMAIL_TAKEN.
 */
export async function registerClinic(input: RegisterClinicInput): Promise<string> {
  const { clinic, owner } = input;
  if (await prisma.staff.findUnique({ where: { email: owner.email }, select: { id: true } })) {
    throw emailTaken();
  }
  const passwordHash = await bcrypt.hash(owner.password, 10);
  const base = clinic.slug ?? slugify(clinic.name);

  for (let attempt = 1; ; attempt++) {
    try {
      return await prisma.$transaction(async (tx) => {
        const slug = clinic.slug ?? (await freeSlug(tx, base));
        const created = await tx.clinic.create({
          data: { name: clinic.name, slug, address: clinic.address, phone: clinic.phone },
          select: { id: true },
        });
        const staff = await tx.staff.create({
          data: {
            clinicId: created.id,
            role: 'OWNER',
            name: owner.name,
            email: owner.email,
            passwordHash,
          },
          select: { id: true },
        });
        return staff.id;
      });
    } catch (err) {
      const hit = uniqueViolation(err);
      if (hit === 'email') throw emailTaken();
      if (hit === 'slug') {
        if (clinic.slug) throw slugTaken();
        if (attempt < SLUG_RETRIES) continue;
      }
      throw err;
    }
  }
}

/** GET /clinics/me: clinic details and onboarding progress. */
export async function getMyClinic(clinicId: string): Promise<ClinicMeResponse> {
  const clinic = await prisma.clinic.findUnique({
    where: { id: clinicId },
    select: { id: true, name: true, slug: true, address: true, phone: true, timezone: true },
  });
  if (!clinic) throw notFound('Clinic');
  const [doctors, doctorsWithHours] = await Promise.all([
    prisma.doctor.count({ where: { clinicId, isActive: true } }),
    prisma.doctor.count({ where: { clinicId, isActive: true, hours: { some: {} } } }),
  ]);
  return { clinic, setup: { doctors, doctorsWithHours } };
}

/** PATCH /clinics/me (owner, D-36). The slug never changes: it's on the printed poster. */
export async function updateMyClinic(
  clinicId: string,
  input: UpdateClinicInput,
): Promise<ClinicMeResponse> {
  await prisma.clinic.update({ where: { id: clinicId }, data: input });
  return getMyClinic(clinicId);
}
