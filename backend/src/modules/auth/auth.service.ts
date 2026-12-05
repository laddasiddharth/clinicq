import type { StaffProfile } from '@clinicq/shared';
import bcrypt from 'bcryptjs';
import { prisma } from '../../db/prisma';
import { AppError } from '../../lib/errors';

// Compared against when the email is unknown, so a wrong email and a wrong password
// take the same time and return the same error (no account enumeration).
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10);

const invalidLogin = () => new AppError('UNAUTHORIZED', 401, 'Wrong email or password');

const profileSelect = {
  id: true,
  name: true,
  email: true,
  role: true,
  clinicId: true,
  doctorId: true,
  isActive: true,
  passwordHash: true,
  clinic: { select: { name: true, slug: true } },
} as const;

type StaffRow = NonNullable<Awaited<ReturnType<typeof findStaff>>>;

function findStaff(where: { email: string } | { id: string }) {
  return prisma.staff.findUnique({ where, select: profileSelect });
}

function toProfile(staff: StaffRow): StaffProfile {
  return {
    id: staff.id,
    name: staff.name,
    email: staff.email,
    role: staff.role,
    clinicId: staff.clinicId,
    clinicName: staff.clinic.name,
    clinicSlug: staff.clinic.slug,
    doctorId: staff.doctorId,
  };
}

export async function login(email: string, password: string): Promise<StaffProfile> {
  const staff = await findStaff({ email });
  const ok = await bcrypt.compare(password, staff?.passwordHash ?? DUMMY_HASH);
  if (!staff || !ok || !staff.isActive) throw invalidLogin();
  return toProfile(staff);
}

/** Current profile for a session; null if the account was deleted or deactivated since login. */
export async function getProfile(staffId: string): Promise<StaffProfile | null> {
  const staff = await findStaff({ id: staffId });
  return staff && staff.isActive ? toProfile(staff) : null;
}
