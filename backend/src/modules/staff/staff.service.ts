import type { StaffInput, StaffMember, StaffUpdateInput } from '@clinicq/shared';
import { Prisma } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { prisma } from '../../db/prisma';
import { AppError, forbidden } from '../../lib/errors';
import { assertDoctorInClinic, type StaffContext } from '../../middleware/scopeClinic';

/**
 * Staff accounts (Phase 4.2, D-36). Only the OWNER calls these (routes check the role).
 * The owner can't demote, deactivate or reset themself here, so a clinic always keeps
 * at least one active owner.
 */

const memberSelect = {
  id: true,
  name: true,
  email: true,
  role: true,
  doctorId: true,
  isActive: true,
  doctor: { select: { name: true } },
} as const;

type MemberRow = Prisma.StaffGetPayload<{ select: typeof memberSelect }>;

const toMember = ({ doctor, ...m }: MemberRow): StaffMember => ({
  ...m,
  doctorName: doctor?.name ?? null,
});

const emailTaken = () =>
  new AppError('EMAIL_TAKEN', 409, 'An account with this email already exists.');
const doctorLinked = () =>
  new AppError('DOCTOR_LINKED', 409, 'This doctor already has an account.');

function mapUnique(err: unknown): never {
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
    const target = JSON.stringify(err.meta?.target ?? '');
    if (target.includes('email')) throw emailTaken();
    if (target.includes('doctor')) throw doctorLinked();
  }
  throw err;
}

/** The doctor a DOCTOR account will link to: in my clinic and not linked to anyone else. */
async function linkableDoctor(owner: StaffContext, doctorId: string, exceptStaffId?: string) {
  const doctor = await assertDoctorInClinic(owner, doctorId);
  const linked = await prisma.staff.findUnique({ where: { doctorId }, select: { id: true } });
  if (linked && linked.id !== exceptStaffId) throw doctorLinked();
  return doctor.id;
}

export async function listStaff(clinicId: string): Promise<StaffMember[]> {
  const rows = await prisma.staff.findMany({
    where: { clinicId },
    select: memberSelect,
    orderBy: [{ isActive: 'desc' }, { role: 'asc' }, { name: 'asc' }],
  });
  return rows.map(toMember);
}

export async function addStaff(owner: StaffContext, input: StaffInput): Promise<StaffMember> {
  const doctorId =
    input.role === 'DOCTOR' && input.doctorId ? await linkableDoctor(owner, input.doctorId) : null;
  if (await prisma.staff.findUnique({ where: { email: input.email }, select: { id: true } })) {
    throw emailTaken();
  }
  const passwordHash = await bcrypt.hash(input.password, 10);
  try {
    const row = await prisma.staff.create({
      data: {
        clinicId: owner.clinicId,
        name: input.name,
        email: input.email,
        role: input.role,
        doctorId,
        passwordHash,
      },
      select: memberSelect,
    });
    return toMember(row);
  } catch (err) {
    mapUnique(err);
  }
}

export async function updateStaff(
  owner: StaffContext,
  member: { id: string; role: StaffMember['role']; doctorId: string | null },
  input: StaffUpdateInput,
): Promise<StaffMember> {
  const self = member.id === owner.id;
  if (self && ((input.role && input.role !== member.role) || input.isActive === false)) {
    throw new AppError(
      'FORBIDDEN',
      403,
      "You can't change your own role or deactivate yourself. Another owner can.",
    );
  }

  const role = input.role ?? member.role;
  let doctorId: string | null = null;
  if (role === 'DOCTOR') {
    const wanted = input.doctorId !== undefined ? input.doctorId : member.doctorId;
    if (!wanted) {
      throw new AppError('VALIDATION_ERROR', 400, 'Choose which doctor this account is for', {
        fields: { doctorId: 'Choose which doctor this account is for' },
      });
    }
    doctorId = wanted === member.doctorId ? wanted : await linkableDoctor(owner, wanted, member.id);
  }

  try {
    const row = await prisma.staff.update({
      where: { id: member.id },
      data: { name: input.name, role, doctorId, isActive: input.isActive },
      select: memberSelect,
    });
    return toMember(row);
  } catch (err) {
    mapUnique(err);
  }
}

/** New password set by the owner; every older session of that account ends (D-36). */
export async function resetPassword(owner: StaffContext, memberId: string, password: string) {
  if (memberId === owner.id) throw forbidden();
  await prisma.staff.update({
    where: { id: memberId },
    data: { passwordHash: await bcrypt.hash(password, 10) },
  });
}
