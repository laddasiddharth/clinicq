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

export async function createDoctor(clinicId: string, name = 'Dr. Test') {
  return prisma.doctor.create({ data: { clinicId, name } });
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
