import type {
  DoctorHoursInput,
  DoctorHoursResponse,
  DoctorInput,
  DoctorUpdateInput,
  QueueStatus,
  StaffDoctor,
} from '@clinicq/shared';
import { prisma } from '../../db/prisma';
import { AppError, notFound } from '../../lib/errors';
import { clinicToday } from '../../lib/time';
import { closeDay, getOrCreateToday } from '../queues/queues.service';

const doctorSelect = {
  id: true,
  name: true,
  specialty: true,
  isActive: true,
  dailyTokenLimit: true,
  avgConsultMinutes: true,
} as const;

async function clinicTimezone(clinicId: string) {
  const clinic = await prisma.clinic.findUnique({
    where: { id: clinicId },
    select: { timezone: true },
  });
  if (!clinic) throw notFound('Clinic');
  return clinic.timezone;
}

/** One doctor in the shape GET /doctors uses (with hours and today's status). */
async function toStaffDoctor(doctorId: string, now = new Date()): Promise<StaffDoctor> {
  const doctor = await prisma.doctor.findUniqueOrThrow({
    where: { id: doctorId },
    select: { ...doctorSelect, clinic: { select: { timezone: true } } },
  });
  const [list] = await listFor({ id: doctor.id }, doctor.clinic.timezone, now);
  return list!;
}

async function listFor(where: { clinicId: string } | { id: string }, tz: string, now: Date) {
  const today = clinicToday(tz, now);
  const rows = await prisma.doctor.findMany({
    where,
    select: {
      ...doctorSelect,
      _count: { select: { hours: true } },
      queueDays: { where: { date: today }, select: { status: true } },
    },
    orderBy: { name: 'asc' },
  });
  return rows.map(({ _count, queueDays, ...d }): StaffDoctor => ({
    ...d,
    hasHours: _count.hours > 0,
    todayStatus: (queueDays[0]?.status as QueueStatus | undefined) ?? null,
  }));
}

/** GET /doctors: every doctor of my clinic, active or not. */
export async function listDoctors(clinicId: string, now = new Date()) {
  return listFor({ clinicId }, await clinicTimezone(clinicId), now);
}

export async function createDoctor(clinicId: string, input: DoctorInput) {
  const doctor = await prisma.doctor.create({
    data: { clinicId, ...input, specialty: input.specialty ?? null },
    select: { id: true },
  });
  return toStaffDoctor(doctor.id);
}

/** PATCH /doctors/:id (and DELETE = isActive false). The caller has checked the clinic. */
export async function updateDoctor(doctorId: string, input: DoctorUpdateInput) {
  await prisma.doctor.update({ where: { id: doctorId }, data: input });
  return toStaffDoctor(doctorId);
}

export async function getHours(doctor: { id: string; name: string }): Promise<DoctorHoursResponse> {
  const hours = await prisma.doctorHours.findMany({
    where: { doctorId: doctor.id },
    select: { weekday: true, startTime: true, endTime: true },
    orderBy: [{ weekday: 'asc' }, { startTime: 'asc' }],
  });
  return { doctor: { id: doctor.id, name: doctor.name }, hours };
}

/** PUT /doctors/:id/hours: replaces the whole week in one transaction (D-36). */
export async function replaceHours(
  doctor: { id: string; name: string },
  { hours }: DoctorHoursInput,
) {
  await prisma.$transaction([
    prisma.doctorHours.deleteMany({ where: { doctorId: doctor.id } }),
    prisma.doctorHours.createMany({ data: hours.map((h) => ({ ...h, doctorId: doctor.id })) }),
  ]);
  return getHours(doctor);
}

/**
 * "Absent today" (D-36): creates today's queue if needed and closes it, cancelling anyone
 * waiting, so the doctor disappears from the patient page. Only before anyone has been called
 * today; after that it's a normal Close on the panel. Idempotent: a CLOSED queue is left as is.
 * Events carry `meta.reason = 'absent'` (patient message) and the usual undo info (D-17).
 */
export async function markAbsent(input: {
  doctorId: string;
  timezone: string;
  staffId: string;
  now?: Date;
}): Promise<{ queueDayId: string; changed: boolean }> {
  const now = input.now ?? new Date();
  return prisma.$transaction(
    async (tx) => {
      const day = await getOrCreateToday(tx, input, now);
      const [row] = await tx.$queryRaw<
        { id: string; status: QueueStatus; current_token_no: number; version: number }[]
      >`SELECT id, status, current_token_no, version FROM queue_days
        WHERE id = ${day.id} FOR UPDATE`;
      if (!row) throw notFound('Queue');
      if (row.status === 'CLOSED') return { queueDayId: row.id, changed: false };
      if (row.current_token_no > 0) {
        throw new AppError(
          'INVALID_STATE',
          409,
          'This doctor has already seen patients today. Use Close on the reception panel instead.',
        );
      }
      await closeDay(tx, row.id, now, {
        meta: {
          action: 'ABSENT',
          reason: 'absent',
          prevQueue: { status: row.status, currentTokenNo: row.current_token_no },
        },
        actorStaffId: input.staffId,
        queueVersion: row.version + 1,
      });
      return { queueDayId: row.id, changed: true };
    },
    { maxWait: 10_000, timeout: 15_000 },
  );
}
