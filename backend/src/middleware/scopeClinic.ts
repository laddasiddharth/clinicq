/**
 * Tenant isolation (rule 5 in docs/ARCHITECTURE.md). Every staff route that takes a doctor, queue-day or
 * token id must load it through one of these helpers before doing anything with it.
 *
 * - A row in another clinic, or a row that doesn't exist, → 404 NOT_FOUND. Never 403:
 *   a 403 would tell clinic B that an id exists in clinic A.
 * - Same for staff accounts (`assertStaffInClinic`, admin only).
 * - DOCTOR staff may only touch their own doctor's queue → 403 FORBIDDEN (D-15).
 *   Same clinic, so nothing leaks by saying "not yours".
 *
 * Pass a transaction client as `db` to load inside a transaction.
 */
import type { Request } from 'express';
import { prisma, type Tx } from '../db/prisma';
import { forbidden, notFound, unauthorized } from '../lib/errors';

export type StaffContext = NonNullable<Request['staff']>;
type Db = Tx | typeof prisma;

function assertDoctorAccess(staff: StaffContext, doctorId: string) {
  if (staff.role === 'DOCTOR' && staff.doctorId !== doctorId) throw forbidden();
}

export async function assertDoctorInClinic(staff: StaffContext, doctorId: string, db: Db = prisma) {
  const doctor = await db.doctor.findUnique({ where: { id: doctorId } });
  if (!doctor || doctor.clinicId !== staff.clinicId) throw notFound('Doctor');
  assertDoctorAccess(staff, doctor.id);
  return doctor;
}

export async function assertQueueDayInClinic(
  staff: StaffContext,
  queueDayId: string,
  db: Db = prisma,
) {
  const queueDay = await db.queueDay.findUnique({
    where: { id: queueDayId },
    include: { doctor: { select: { clinicId: true, name: true } } },
  });
  if (!queueDay || queueDay.doctor.clinicId !== staff.clinicId) throw notFound('Queue');
  assertDoctorAccess(staff, queueDay.doctorId);
  return queueDay;
}

export async function assertTokenInClinic(staff: StaffContext, tokenId: string, db: Db = prisma) {
  const token = await db.token.findUnique({
    where: { id: tokenId },
    include: {
      queueDay: { select: { id: true, doctorId: true, doctor: { select: { clinicId: true } } } },
    },
  });
  if (!token || token.queueDay.doctor.clinicId !== staff.clinicId) throw notFound('Token');
  assertDoctorAccess(staff, token.queueDay.doctorId);
  return token;
}

/** A staff account of my clinic (admin, D-36); another clinic's or a missing one → 404. */
export async function assertStaffInClinic(staff: StaffContext, staffId: string, db: Db = prisma) {
  const member = await db.staff.findUnique({ where: { id: staffId } });
  if (!member || member.clinicId !== staff.clinicId) throw notFound('Staff member');
  return member;
}

/** `req.staff` for routes behind `requireAuth`; throws 401 if the middleware was skipped. */
export function staffOf(req: Request): StaffContext {
  if (!req.staff) throw unauthorized();
  return req.staff;
}
