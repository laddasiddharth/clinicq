import type { StaffRole } from '@clinicq/shared';
import bcrypt from 'bcryptjs';
import { prisma } from '../src/db/prisma';

export const TEST_PASSWORD = 'test-password-123';
// Low cost keeps tests fast; production hashes use cost 10.
const testHash = bcrypt.hashSync(TEST_PASSWORD, 4);

let counter = 0;
const unique = () => `${Date.now().toString(36)}${(counter++).toString(36)}`;

export async function createClinic(name = 'Test Clinic') {
  return prisma.clinic.create({ data: { name, slug: `clinic-${unique()}` } });
}

export interface DoctorOptions {
  /** Hours every day 00:00–23:59, so real-clock HTTP tests can always take tokens. */
  alwaysOpen?: boolean;
  hours?: { weekday: number; startTime: string; endTime: string }[];
  dailyTokenLimit?: number;
  isActive?: boolean;
}

export async function createDoctor(clinicId: string, name = 'Dr. Test', opts: DoctorOptions = {}) {
  const hours =
    opts.hours ??
    (opts.alwaysOpen
      ? [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startTime: '00:00', endTime: '23:59' }))
      : []);
  return prisma.doctor.create({
    data: {
      clinicId,
      name,
      dailyTokenLimit: opts.dailyTokenLimit,
      isActive: opts.isActive,
      hours: { create: hours },
    },
  });
}

export async function createStaff(
  clinicId: string,
  role: StaffRole,
  overrides: { email?: string; doctorId?: string; isActive?: boolean } = {},
) {
  return prisma.staff.create({
    data: {
      clinicId,
      role,
      name: `${role.toLowerCase()} ${unique()}`,
      email: overrides.email ?? `${role.toLowerCase()}-${unique()}@test.local`,
      passwordHash: testHash,
      doctorId: overrides.doctorId,
      isActive: overrides.isActive ?? true,
    },
  });
}
