/**
 * Read-only views for patients (no login). Nothing here may expose another patient's name or
 * phone (CLAUDE.md rule 7): the clinic page has counts only, a token view has its own name only.
 */
import type {
  PublicClinicResponse,
  PublicDoctor,
  QueueStatus,
  TokenStatus,
  TokenView,
} from '@clinicq/shared';
import { prisma } from '../../db/prisma';
import { notFound } from '../../lib/errors';
import { isAcceptingTokens } from '../../lib/hours';
import { clinicToday } from '../../lib/time';
import { countAhead, estimateFor, loadEstimateContext } from '../queues/queues.estimate';

/** Clinic page: active doctors that haven't been closed for today, with counts only. */
export async function getPublicClinic(
  slug: string,
  now: Date = new Date(),
): Promise<PublicClinicResponse> {
  const clinic = await prisma.clinic.findUnique({ where: { slug } });
  if (!clinic) throw notFound('Clinic');
  const today = clinicToday(clinic.timezone, now);

  const doctors = await prisma.doctor.findMany({
    where: { clinicId: clinic.id, isActive: true },
    include: {
      hours: true,
      queueDays: {
        where: { date: today },
        select: {
          status: true,
          _count: { select: { tokens: { where: { status: 'WAITING' } } } },
        },
      },
    },
    orderBy: { name: 'asc' },
  });

  const visible: PublicDoctor[] = [];
  for (const d of doctors) {
    const queue = d.queueDays[0];
    // Absent today = staff closed today's queue: hidden like an inactive doctor (DECISIONS).
    if (queue?.status === 'CLOSED') continue;

    const check = isAcceptingTokens(d.hours, clinic.timezone, now);
    let nextOpenAt: Date | null = null;
    if (!check.ok && check.reason === 'TOO_EARLY') nextOpenAt = check.sessionStart;
    if (!check.ok && check.reason === 'CLOSED') nextOpenAt = check.nextOpenAt;

    visible.push({
      id: d.id,
      name: d.name,
      specialty: d.specialty,
      isOpenNow: check.ok,
      closedReason: check.ok ? null : check.reason,
      nextOpenAt: nextOpenAt?.toISOString() ?? null,
      waitingCount: queue?._count.tokens ?? 0,
    });
  }

  return {
    clinic: { name: clinic.name, address: clinic.address, slug: clinic.slug },
    doctors: visible,
  };
}

/** A patient's own token: position, wait range and a status line (DECISIONS D-18). */
export async function getTokenView(tokenId: string, now: Date = new Date()): Promise<TokenView> {
  const token = await prisma.token.findUnique({
    where: { id: tokenId },
    include: {
      queueDay: {
        include: {
          doctor: {
            select: { id: true, name: true, isActive: true, clinic: true },
          },
        },
      },
    },
  });
  if (!token) throw notFound('Token');
  const { queueDay } = token;
  const { doctor } = queueDay;
  const isPast = queueDay.date.getTime() < clinicToday(doctor.clinic.timezone, now).getTime();

  const inLine = token.status === 'WAITING' && !isPast;
  let peopleAhead = 0;
  if (inLine) {
    const line = await prisma.token.findMany({
      where: { queueDayId: queueDay.id, status: { in: ['WAITING', 'CALLED'] } },
      select: { id: true, status: true, isPriority: true, recalledAt: true, tokenNo: true },
    });
    peopleAhead = countAhead(line, token);
  }

  const showEstimate = inLine && doctor.isActive && queueDay.status !== 'CLOSED';
  const estimate = showEstimate
    ? estimateFor(peopleAhead, await loadEstimateContext(prisma, queueDay.id, now))
    : null;

  return {
    id: token.id,
    tokenNo: token.tokenNo,
    isPriority: token.isPriority,
    status: token.status,
    patientName: token.patientName,
    doctor: { id: doctor.id, name: doctor.name },
    clinic: { name: doctor.clinic.name, slug: doctor.clinic.slug },
    queue: {
      queueDayId: queueDay.id,
      status: queueDay.status,
      version: queueDay.version,
      currentTokenNo: queueDay.currentTokenNo > 0 ? queueDay.currentTokenNo : null,
    },
    peopleAhead,
    estimate,
    message: tokenMessage({
      status: token.status,
      queueStatus: queueDay.status,
      peopleAhead,
      isPast,
      doctorActive: doctor.isActive,
    }),
  };
}

export interface MessageInput {
  status: TokenStatus;
  queueStatus: QueueStatus;
  peopleAhead: number;
  /** The token belongs to an earlier clinic-local day. */
  isPast: boolean;
  doctorActive: boolean;
}

/** The one-line status shown on the patient's token page (D-18). null = just show the numbers. */
export function tokenMessage(m: MessageInput): string | null {
  if (m.status === 'DONE') return 'Consultation done. Get well soon.';
  if (m.isPast) return 'This token was for an earlier day.';

  switch (m.status) {
    case 'CALLED':
      return "It's your turn. Please go in.";
    case 'SKIPPED':
      return 'You missed your turn. Please speak to the reception desk.';
    case 'CANCELLED':
      return m.queueStatus === 'CLOSED' ? 'Clinic closed for today.' : 'This token was cancelled.';
    case 'WAITING':
      if (!m.doctorActive) return 'Doctor unavailable today, please contact the clinic.';
      if (m.queueStatus === 'CLOSED') return 'Clinic closed for today.';
      if (m.queueStatus === 'PAUSED') {
        return m.peopleAhead === 0
          ? "Doctor on a short break. You're next."
          : 'Doctor on a short break.';
      }
      return m.peopleAhead === 0 ? "You're next." : null;
  }
}
