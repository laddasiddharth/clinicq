import {
  ACTIVE_TOKEN_STATUSES,
  type BookingDay,
  type IssuedToken,
  type Locale,
  MAX_ACTIVE_TOKENS_PER_PHONE,
  normalizeName,
  type TokenSource,
} from '@clinicq/shared';
import { formatInTimeZone } from 'date-fns-tz';
import { prisma, type Tx } from '../../db/prisma';
import { AppError, notFound } from '../../lib/errors';
import { estimateMidpoint, estimateWait, rollingAverage } from '../../lib/estimate';
import { firstSessionStart, type HoursCheck, isAcceptingTokens } from '../../lib/hours';
import { clinicToday, clinicTomorrow } from '../../lib/time';
import { countAhead, getRecentDurations, sessionOffsetMin } from '../queues/queues.estimate';
import { getOrCreateDay } from '../queues/queues.service';
import { ALMOST_TURN_AHEAD } from '../../notifications/triggers';

export interface IssueTokenInput {
  doctorId: string;
  patientName: string;
  /** E.164 (+91…), or '' for a walk-in without a phone. */
  patientPhone: string;
  source: TokenSource;
  isPriority?: boolean;
  /** Staff walk-ins: skip the opening-hours check and the daily limit (DECISIONS). */
  byStaff?: { staffId: string };
  phoneVerified?: boolean;
  /** Patients only (D-40): `tomorrow` books ahead. Default today. */
  day?: BookingDay;
  /** The patient page's language; Telegram alerts use it (D-47). Default en. */
  lang?: Locale;
}

export interface IssueTokenResult {
  token: IssuedToken;
  existing: boolean;
  overLimit: boolean;
}

/**
 * Issue a token for a doctor's queue: today's, or tomorrow's when a patient books ahead (D-40).
 * A patient booking before today's session opens for tokens, or for tomorrow, gets source BOOKED
 * and the next number of that day, like anyone else.
 *
 * Order matters for correctness:
 *  1. Lock today's queue_days row (FOR UPDATE). Every issue for this doctor now runs one
 *     at a time, so the duplicate check below can't be raced by an identical request.
 *  2. Duplicate → return the existing token (D-03). No number is used up.
 *  3. Phone limit, daily limit, queue status.
 *  4. last_token_no + 1 → insert. The unique (queue_day_id, token_no) index is the safety net.
 */
export async function issueToken(
  input: IssueTokenInput,
  now: Date = new Date(),
): Promise<IssueTokenResult> {
  return prisma.$transaction((tx) => issueTokenTx(tx, input, now), {
    // 50 patients scanning at once queue up on the row lock; give them time.
    maxWait: 10_000,
    timeout: 15_000,
  });
}

async function issueTokenTx(tx: Tx, input: IssueTokenInput, now: Date): Promise<IssueTokenResult> {
  const isStaff = Boolean(input.byStaff);
  const doctor = await tx.doctor.findUnique({
    where: { id: input.doctorId },
    include: { clinic: { select: { timezone: true } }, hours: true },
  });
  if (!doctor) throw notFound('Doctor');
  if (!doctor.isActive) {
    throw new AppError(
      'DOCTOR_UNAVAILABLE',
      409,
      `${doctor.name} is not available today. Please contact the clinic.`,
    );
  }
  const tz = doctor.clinic.timezone;

  const tomorrow = !isStaff && input.day === 'tomorrow';
  let booked = tomorrow;
  const date = tomorrow ? clinicTomorrow(tz, now) : clinicToday(tz, now);
  const dayWord = tomorrow ? 'tomorrow' : 'today';
  if (tomorrow) {
    if (!firstSessionStart(doctor.hours, tz, date)) {
      throw new AppError(
        'OUTSIDE_HOURS',
        409,
        `${doctor.name} has no session tomorrow. Please contact the clinic.`,
        { reason: 'NO_SESSION' },
      );
    }
  } else if (!isStaff) {
    const hours = isAcceptingTokens(doctor.hours, tz, now);
    // Before today's session opens for tokens, a patient books it ahead (D-40).
    if (!hours.ok && hours.reason === 'TOO_EARLY') booked = true;
    else if (!hours.ok) throw outsideHours(doctor.name, hours, tz);
  }

  const day = await getOrCreateDay(tx, { doctorId: doctor.id, timezone: tz }, date, now);
  const [queue] = await tx.$queryRaw<
    { status: string; last_token_no: number; current_token_no: number }[]
  >`SELECT status, last_token_no, current_token_no FROM queue_days WHERE id = ${day.id} FOR UPDATE`;
  if (!queue) throw notFound('Queue');

  if (queue.status === 'CLOSED') {
    throw new AppError(
      'QUEUE_CLOSED',
      409,
      `${doctor.name}'s queue is closed for ${dayWord}. Please contact the clinic.`,
    );
  }

  if (input.patientPhone) {
    const existing = await findDuplicate(tx, day.id, input.patientPhone, input.patientName);
    if (existing) return { token: existing, existing: true, overLimit: false };

    const activeForPhone = await tx.token.count({
      where: {
        patientPhone: input.patientPhone,
        status: { in: [...ACTIVE_TOKEN_STATUSES] },
        queueDay: { date, doctor: { clinicId: doctor.clinicId } },
      },
    });
    if (activeForPhone >= MAX_ACTIVE_TOKENS_PER_PHONE) {
      throw new AppError(
        'PHONE_LIMIT',
        409,
        `This phone number already has ${MAX_ACTIVE_TOKENS_PER_PHONE} tokens ${dayWord}. ` +
          'Please ask at the reception desk.',
      );
    }
  }

  if (!isStaff && queue.last_token_no >= doctor.dailyTokenLimit) {
    throw new AppError(
      'QUEUE_FULL',
      409,
      tomorrow
        ? "Tomorrow's tokens are full. Please call the clinic."
        : "Today's tokens are full. Please visit tomorrow or call the clinic.",
    );
  }

  const [next] = await tx.$queryRaw<{ last_token_no: number }[]>`
    UPDATE queue_days SET last_token_no = last_token_no + 1, version = version + 1
    WHERE id = ${day.id} RETURNING last_token_no`;
  const tokenNo = next!.last_token_no;
  const isPriority = input.isPriority ?? false;

  // Wait estimate at creation, kept for the accuracy metric (reports: estimateErrorMin).
  // None for tomorrow: nothing about tomorrow's pace is known yet (D-40).
  const line = await tx.token.findMany({
    where: { queueDayId: day.id, status: { in: ['WAITING', 'CALLED'] } },
    select: { id: true, status: true, isPriority: true, recalledAt: true, tokenNo: true },
  });
  const ahead = countAhead(line, { isPriority, recalledAt: null, tokenNo });
  const estimate = tomorrow
    ? null
    : estimateWait({
        peopleAhead: ahead,
        avgConsultMinutes: rollingAverage(
          await getRecentDurations(tx, day.id),
          doctor.avgConsultMinutes,
        ),
        paused: queue.status === 'PAUSED',
        sessionStartsInMin: sessionOffsetMin(doctor.hours, tz, now, queue.current_token_no > 0),
      });
  const source: TokenSource = booked ? 'BOOKED' : input.source;

  const token = await tx.token.create({
    data: {
      queueDayId: day.id,
      tokenNo,
      patientName: input.patientName,
      patientPhone: input.patientPhone,
      phoneVerified: input.phoneVerified ?? false,
      lang: input.lang ?? 'en',
      source,
      isPriority,
      estimatedWaitMin: estimate ? estimateMidpoint(estimate) : null,
      // Joined almost at the front: no "almost your turn" message, ever (DECISIONS, D-31).
      notifiedAt: ahead <= ALMOST_TURN_AHEAD ? now : null,
      createdAt: now,
    },
    select: issuedSelect,
  });

  await tx.event.create({
    data: {
      tokenId: token.id,
      queueDayId: day.id,
      type: 'CREATED',
      toStatus: 'WAITING',
      meta: { source, isPriority },
      actorStaffId: input.byStaff?.staffId ?? null,
      at: now,
    },
  });

  return { token, existing: false, overLimit: tokenNo > doctor.dailyTokenLimit };
}

const issuedSelect = {
  id: true,
  tokenNo: true,
  isPriority: true,
  status: true,
  queueDayId: true,
} as const;

async function findDuplicate(tx: Tx, queueDayId: string, phone: string, name: string) {
  const candidates = await tx.token.findMany({
    where: { queueDayId, patientPhone: phone, status: { in: [...ACTIVE_TOKEN_STATUSES] } },
    select: { ...issuedSelect, patientName: true },
    orderBy: { tokenNo: 'asc' },
  });
  const wanted = normalizeName(name);
  const match = candidates.find((t) => normalizeName(t.patientName) === wanted);
  if (!match) return null;
  const { patientName: _patientName, ...token } = match;
  return token;
}

function outsideHours(doctorName: string, check: Exclude<HoursCheck, { ok: true }>, tz: string) {
  const at = (d: Date) => formatInTimeZone(d, tz, 'h:mm a');
  const on = (d: Date) => formatInTimeZone(d, tz, 'EEE d MMM, h:mm a');
  switch (check.reason) {
    case 'TOO_EARLY':
      return new AppError(
        'OUTSIDE_HOURS',
        409,
        `Tokens for ${doctorName} open at ${at(check.opensAt)}. The doctor starts at ${at(check.sessionStart)}.`,
        { reason: check.reason, opensAt: check.opensAt, sessionStart: check.sessionStart },
      );
    case 'CLOSED':
      return new AppError(
        'OUTSIDE_HOURS',
        409,
        `${doctorName} has finished for today. Next session: ${on(check.nextOpenAt)}.`,
        { reason: check.reason, nextOpenAt: check.nextOpenAt },
      );
    case 'NO_HOURS':
      return new AppError(
        'OUTSIDE_HOURS',
        409,
        `${doctorName} is not taking tokens online. Please contact the clinic.`,
        { reason: check.reason },
      );
  }
}

/**
 * Patient cancels their own token (F10, D-23). The token's UUID is the only credential (D-09).
 *
 * Takes the queue row lock like every queue change, but no `expectedVersion`: the patient
 * isn't running the queue. WAITING / SKIPPED → CANCELLED (+ event, version + 1); already
 * CANCELLED → nothing changes; CALLED / DONE → 409 INVALID_STATE.
 */
export async function cancelTokenByPatient(
  tokenId: string,
  now: Date = new Date(),
): Promise<{ queueDayId: string; changed: boolean }> {
  return prisma.$transaction(async (tx) => {
    const found = await tx.token.findUnique({
      where: { id: tokenId },
      select: { queueDayId: true },
    });
    if (!found) throw notFound('Token');
    const { queueDayId } = found;

    await tx.$queryRaw`SELECT id FROM queue_days WHERE id = ${queueDayId} FOR UPDATE`;
    // Re-read under the lock: a staff action may have changed it meanwhile.
    const token = await tx.token.findUniqueOrThrow({
      where: { id: tokenId },
      select: { status: true },
    });

    if (token.status === 'CANCELLED') return { queueDayId, changed: false };
    if (token.status !== 'WAITING' && token.status !== 'SKIPPED') {
      throw new AppError(
        'INVALID_STATE',
        409,
        token.status === 'CALLED'
          ? 'You are being called. Please speak to the reception desk.'
          : 'This token is already done.',
      );
    }

    const [queue] = await tx.$queryRaw<{ version: number }[]>`
      UPDATE queue_days SET version = version + 1 WHERE id = ${queueDayId} RETURNING version`;
    await tx.token.update({
      where: { id: tokenId },
      data: { status: 'CANCELLED', cancelledAt: now },
    });
    await tx.event.create({
      data: {
        tokenId,
        queueDayId,
        type: 'CANCELLED',
        fromStatus: token.status,
        toStatus: 'CANCELLED',
        queueVersion: queue!.version,
        meta: { action: 'PATIENT_CANCEL' },
        actorStaffId: null,
        at: now,
      },
    });
    return { queueDayId, changed: true };
  });
}
