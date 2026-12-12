/**
 * Read-only views for patients (no login). Nothing here may expose another patient's name or
 * phone (rule 7 in docs/ARCHITECTURE.md): the clinic page has counts only, a token view has its own name only.
 */
import {
  ACTIVE_TOKEN_STATUSES,
  type FindTokensResponse,
  type PublicClinicResponse,
  type PublicDisplayResponse,
  type PublicDoctor,
  type QueueStatus,
  type TokenStatus,
  type TokenMessageCode,
  type TokenView,
} from '@clinicq/shared';
import { prisma } from '../../db/prisma';
import { notFound } from '../../lib/errors';
import { firstSessionStart, isAcceptingTokens } from '../../lib/hours';
import { addDays, clinicToday } from '../../lib/time';
import { countAhead, estimateFor, loadEstimateContext } from '../queues/queues.estimate';
import { buildSnapshots } from '../queues/queues.snapshot';
import { getTelegramBotUsername } from '../../notifications/telegram.bot';
import { ClinicPageCache } from './clinicCache';

type PublicClinicPage = Omit<PublicClinicResponse, 'otpRequired' | 'otpAvailable'>;

/** The clinic page, kept 30 s per slug and dropped when one of the clinic's queues changes (D-46). */
export const clinicPageCache = new ClinicPageCache<PublicClinicPage>(30_000);

/** `getPublicClinic` through the 30 s cache (D-46). */
export async function getPublicClinicCached(slug: string): Promise<PublicClinicPage> {
  const hit = clinicPageCache.get(slug);
  if (hit) return hit;
  const { clinicId, page } = await loadPublicClinic(slug, new Date());
  clinicPageCache.set(slug, clinicId, page);
  return page;
}

/**
 * Drop the cached clinic page of the clinic this queue belongs to (D-46). Called after every
 * committed queue change, so waiting counts and absent doctors show at once on this process.
 */
export async function forgetClinicPageOf(queueDayId: string): Promise<void> {
  if (clinicPageCache.size === 0) return; // nothing to drop: skip the lookup
  const queue = await prisma.queueDay.findUnique({
    where: { id: queueDayId },
    select: { doctor: { select: { clinicId: true } } },
  });
  if (queue) clinicPageCache.forgetClinic(queue.doctor.clinicId);
}

/** Clinic page: active doctors that haven't been closed for today, with counts only. */
export async function getPublicClinic(
  slug: string,
  now: Date = new Date(),
): Promise<PublicClinicPage> {
  return (await loadPublicClinic(slug, now)).page;
}

async function loadPublicClinic(
  slug: string,
  now: Date,
): Promise<{ clinicId: string; page: PublicClinicPage }> {
  const clinic = await prisma.clinic.findUnique({ where: { slug } });
  if (!clinic) throw notFound('Clinic');
  const today = clinicToday(clinic.timezone, now);
  const tomorrow = addDays(today, 1);

  const doctors = await prisma.doctor.findMany({
    where: { clinicId: clinic.id, isActive: true },
    include: {
      hours: true,
      queueDays: {
        where: { date: { in: [today, tomorrow] } },
        select: {
          date: true,
          status: true,
          lastTokenNo: true,
          _count: { select: { tokens: { where: { status: 'WAITING' } } } },
        },
      },
    },
    orderBy: { name: 'asc' },
  });

  const visible: PublicDoctor[] = [];
  for (const d of doctors) {
    const queue = d.queueDays.find((q) => q.date.getTime() === today.getTime());
    const queueTomorrow = d.queueDays.find((q) => q.date.getTime() === tomorrow.getTime());
    // Same rule as taking a token: the next number would pass the limit (D-52).
    const full = (q: typeof queue) => (q?.lastTokenNo ?? 0) >= d.dailyTokenLimit;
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
      tomorrowStartsAt:
        firstSessionStart(d.hours, clinic.timezone, tomorrow)?.toISOString() ?? null,
      todayFull: full(queue),
      tomorrowFull: full(queueTomorrow),
    });
  }

  return {
    clinicId: clinic.id,
    page: {
      clinic: { name: clinic.name, address: clinic.address, slug: clinic.slug },
      doctors: visible,
    },
  };
}

/**
 * Waiting-room TV (D-26): every active doctor with today's public snapshot, or null when today's
 * queue doesn't exist yet. Read-only: never creates queue days (D-10); the first token's
 * broadcast to the clinic's display room fills the column in.
 */
export async function getDisplay(
  slug: string,
  now: Date = new Date(),
): Promise<PublicDisplayResponse> {
  const clinic = await prisma.clinic.findUnique({ where: { slug } });
  if (!clinic) throw notFound('Clinic');
  const today = clinicToday(clinic.timezone, now);

  const doctors = await prisma.doctor.findMany({
    where: { clinicId: clinic.id, isActive: true },
    select: {
      id: true,
      name: true,
      hours: true,
      queueDays: { where: { date: today }, select: { id: true } },
    },
    orderBy: { name: 'asc' },
  });

  return {
    clinic: { name: clinic.name, slug: clinic.slug },
    doctors: await Promise.all(
      doctors.map(async (d) => {
        const queue = d.queueDays[0];
        const snapshot = queue ? (await buildSnapshots(prisma, queue.id, now)).public : null;
        // No session left today (or no hours): the TV says "Closed for today", not "Not started".
        const check = isAcceptingTokens(d.hours, clinic.timezone, now);
        const doneForToday = !check.ok && check.reason !== 'TOO_EARLY';
        return { id: d.id, name: d.name, snapshot, doneForToday };
      }),
    ),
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
            select: { id: true, name: true, isActive: true, clinic: true, hours: true },
          },
        },
      },
    },
  });
  if (!token) throw notFound('Token');
  const { queueDay } = token;
  const { doctor } = queueDay;
  const today = clinicToday(doctor.clinic.timezone, now).getTime();
  const isPast = queueDay.date.getTime() < today;
  // Booked for a later day (D-40): the number is fixed, the line and its pace aren't yet.
  const isFuture = queueDay.date.getTime() > today;

  const inLine = token.status === 'WAITING' && !isPast && !isFuture;
  let peopleAhead = 0;
  if (inLine) {
    const line = await prisma.token.findMany({
      where: { queueDayId: queueDay.id, status: { in: ['WAITING', 'CALLED'] } },
      select: { id: true, status: true, isPriority: true, recalledAt: true, tokenNo: true },
    });
    peopleAhead = countAhead(line, token);
  }

  // "Now serving" is the patient with the doctor right now, as on the TV: none between patients.
  const inRoom = await prisma.token.findFirst({
    where: { queueDayId: queueDay.id, status: 'CALLED' },
    select: { tokenNo: true },
  });

  const showEstimate = inLine && doctor.isActive && queueDay.status !== 'CLOSED';
  const estimate = showEstimate
    ? estimateFor(peopleAhead, await loadEstimateContext(prisma, queueDay.id, now))
    : null;

  const messageCode = tokenMessageCode({
    status: token.status,
    queueStatus: queueDay.status,
    peopleAhead,
    isPast,
    isFuture,
    doctorActive: doctor.isActive,
    doctorAbsent: queueDay.status === 'CLOSED' && (await closedAsAbsent(queueDay.id)),
  });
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
      currentTokenNo: inRoom?.tokenNo ?? null,
    },
    date: queueDay.date.toISOString().slice(0, 10),
    isFuture,
    startsAt: isFuture
      ? (firstSessionStart(doctor.hours, doctor.clinic.timezone, queueDay.date)?.toISOString() ??
        null)
      : null,
    peopleAhead,
    estimate,
    message: messageCode ? TOKEN_MESSAGES_EN[messageCode] : null,
    messageCode,
    alerts: telegramAlerts(token),
  };
}

/** Deep link to the clinic's Telegram bot for this token (D-34); null without a bot. */
function telegramAlerts(token: { id: string; notifyChannel: string | null }) {
  const bot = getTelegramBotUsername();
  return {
    telegramUrl: bot ? `https://t.me/${bot}?start=${token.id}` : null,
    telegramLinked: token.notifyChannel === 'TELEGRAM',
  };
}

export interface MessageInput {
  status: TokenStatus;
  queueStatus: QueueStatus;
  peopleAhead: number;
  /** The token belongs to an earlier clinic-local day. */
  isPast: boolean;
  /** Booked for a later day (D-40): the page shows the booking instead of a message. */
  isFuture?: boolean;
  doctorActive: boolean;
  /** Today's queue was closed with "Absent today" (D-36), not at the end of a working day. */
  doctorAbsent?: boolean;
}

/** The queue's close event came from "Absent today" (meta.reason = 'absent', D-36). */
async function closedAsAbsent(queueDayId: string): Promise<boolean> {
  const event = await prisma.event.findFirst({
    where: { queueDayId, type: 'QUEUE_CLOSED' },
    orderBy: { at: 'desc' },
    select: { meta: true },
  });
  const meta = event?.meta;
  return !!meta && typeof meta === 'object' && !Array.isArray(meta) && meta.reason === 'absent';
}

/** The one-line status shown on the patient's token page (D-18). null = just show the numbers. */
/** The status line's meaning (D-47); null when there's nothing to say. */
export function tokenMessageCode(m: MessageInput): TokenMessageCode | null {
  if (m.status === 'DONE') return 'DONE';
  if (m.isPast) return 'PAST';
  if (m.isFuture) {
    if (m.status === 'CANCELLED') return 'BOOKING_CANCELLED';
    return m.doctorActive ? null : 'DOCTOR_UNAVAILABLE';
  }

  switch (m.status) {
    case 'CALLED':
      return 'YOUR_TURN';
    case 'SKIPPED':
      return 'MISSED';
    case 'CANCELLED':
      if (m.queueStatus !== 'CLOSED') return 'CANCELLED';
      return m.doctorAbsent ? 'DOCTOR_UNAVAILABLE_TODAY' : 'CLINIC_CLOSED';
    case 'WAITING':
      if (!m.doctorActive || m.doctorAbsent) return 'DOCTOR_UNAVAILABLE_TODAY';
      if (m.queueStatus === 'CLOSED') return 'CLINIC_CLOSED';
      if (m.queueStatus === 'PAUSED') return m.peopleAhead === 0 ? 'BREAK_NEXT' : 'BREAK';
      return m.peopleAhead === 0 ? 'NEXT' : null;
  }
}

/** The English status line, sent as `TokenView.message`; the page translates by code (D-47). */
export const TOKEN_MESSAGES_EN: Record<TokenMessageCode, string> = {
  DONE: 'Consultation done. Get well soon.',
  PAST: 'This token was for an earlier day.',
  BOOKING_CANCELLED: 'This booking was cancelled.',
  DOCTOR_UNAVAILABLE: 'Doctor unavailable, please contact the clinic.',
  DOCTOR_UNAVAILABLE_TODAY: 'Doctor unavailable today, please contact the clinic.',
  YOUR_TURN: "It's your turn. Please go in.",
  MISSED: 'You missed your turn. Please speak to the reception desk.',
  CANCELLED: 'This token was cancelled.',
  CLINIC_CLOSED: 'Clinic closed for today.',
  BREAK: 'Doctor on a short break.',
  BREAK_NEXT: "Doctor on a short break. You're next.",
  NEXT: "You're next.",
};

export function tokenMessage(m: MessageInput): string | null {
  const code = tokenMessageCode(m);
  return code ? TOKEN_MESSAGES_EN[code] : null;
}

/**
 * "Find my token" (D-33): today's active tokens (WAITING, CALLED, SKIPPED), and
 * tomorrow's booked ones (D-40), for a
 * verified phone in one clinic, across its doctors, oldest first. The caller proves the phone
 * with an OTP ticket; this only reads.
 */
export async function findTokensForPhone(
  slug: string,
  phone: string,
  now: Date = new Date(),
): Promise<FindTokensResponse> {
  const clinic = await prisma.clinic.findUnique({
    where: { slug },
    select: { id: true, timezone: true },
  });
  if (!clinic) throw notFound('Clinic');

  const rows = await prisma.token.findMany({
    where: {
      patientPhone: phone,
      status: { in: [...ACTIVE_TOKEN_STATUSES] },
      queueDay: {
        date: {
          gte: clinicToday(clinic.timezone, now),
          lte: addDays(clinicToday(clinic.timezone, now), 1),
        },
        doctor: { clinicId: clinic.id },
      },
    },
    orderBy: [{ queueDay: { date: 'asc' } }, { createdAt: 'asc' }],
    select: { id: true },
  });
  // At most 3 per phone per clinic per day (D-03), two days: one view each is fine.
  const tokens = await Promise.all(rows.map((r) => getTokenView(r.id, now)));
  return { tokens };
}
