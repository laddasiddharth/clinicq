import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import {
  OTP_RESEND_AFTER_SEC,
  type OtpInvalidReason,
  type OtpSendResponse,
  type OtpVerifyResponse,
} from '@clinicq/shared';
import { env } from '../../config/env';
import { prisma } from '../../db/prisma';
import { AppError } from '../../lib/errors';
import { OTP_TICKET_TTL_SECONDS, signOtpTicket, verifyOtpTicket } from '../../lib/jwt';
import { logger } from '../../lib/logger';
import { createConsoleNotifier } from '../../notifications/console';
import { getNotifier, type Notifier } from '../../notifications/notifier';
import { otpMessage } from '../../notifications/templates';

export const OTP_TTL_MS = 5 * 60 * 1000;
export const OTP_MAX_ATTEMPTS = 5;
/** D-12: counted in the database, so a restart doesn't reset them. */
export const OTP_PER_PHONE_PER_HOUR = 3;
export const OTP_PER_IP_PER_HOUR = 10;
const HOUR_MS = 60 * 60 * 1000;

/** sha256(code + pepper). The plain code is never stored or logged (rule 10 in docs/ARCHITECTURE.md). */
function hashCode(code: string): string {
  return createHash('sha256')
    .update(code + env.OTP_PEPPER)
    .digest('hex');
}

function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Who delivers codes (D-32, D-41). A code must reach the phone number itself: only SMS does
 * that. Dev prints it on the console (also with Telegram, which only knows chat ids).
 * Production without SMS gets null, so codes are refused instead of written to the server log
 * (rule 10) where no patient would ever see them.
 */
export function otpDelivery(notifier: Notifier, production: boolean): Notifier | null {
  if (notifier.channel === 'msg91') return notifier;
  if (production) return null;
  return notifier.channel === 'telegram' ? createConsoleNotifier({ production: false }) : notifier;
}

/** Whether this server can send a code at all (the clinic page hides "Find my token" if not). */
export function canSendOtp(): boolean {
  return otpDelivery(getNotifier(), env.NODE_ENV === 'production') !== null;
}

const tooMany = (message: string) => new AppError('RATE_LIMITED', 429, message);

/** Create a code for `phone` (E.164), send it, and return the request id to verify against. */
export async function sendOtp(phone: string, ip: string | undefined): Promise<OtpSendResponse> {
  const delivery = otpDelivery(getNotifier(), env.NODE_ENV === 'production');
  if (!delivery) {
    throw new AppError(
      'OTP_UNAVAILABLE',
      503,
      "Codes can't be sent at this clinic yet. Please ask at the reception desk.",
    );
  }
  const since = new Date(Date.now() - HOUR_MS);
  const [perPhone, perIp] = await Promise.all([
    prisma.otpRequest.count({ where: { phone, createdAt: { gt: since } } }),
    ip ? prisma.otpRequest.count({ where: { ip, createdAt: { gt: since } } }) : 0,
  ]);
  if (perPhone >= OTP_PER_PHONE_PER_HOUR) {
    throw tooMany(
      'Too many codes for this number. Please try again in an hour or ask at the reception desk.',
    );
  }
  if (perIp >= OTP_PER_IP_PER_HOUR) {
    throw tooMany('Too many codes from this network. Please ask at the reception desk.');
  }

  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  const now = new Date();
  const row = await prisma.otpRequest.create({
    data: {
      phone,
      ip: ip ?? null,
      codeHash: hashCode(code),
      expiresAt: new Date(now.getTime() + OTP_TTL_MS),
      createdAt: now,
    },
    select: { id: true },
  });

  const sent = await delivery
    .send(phone, otpMessage({ code }), 'OTP')
    .catch((err: unknown) => ({ ok: false, error: String(err) }));
  if (!sent.ok) {
    // D-32: a provider outage must not use up the patient's codes for the hour.
    await prisma.otpRequest.delete({ where: { id: row.id } });
    logger.error({ requestId: row.id, error: sent.error }, 'OTP_SEND_FAILED');
    throw new AppError('OTP_SEND_FAILED', 503, 'Could not send the code. Please try again.');
  }

  return {
    requestId: row.id,
    expiresInSec: OTP_TTL_MS / 1000,
    resendAfterSec: OTP_RESEND_AFTER_SEC,
  };
}

function invalid(reason: OtpInvalidReason, message: string, extra: object = {}) {
  return new AppError('OTP_INVALID', 400, message, { reason, ...extra });
}

/** Check a code. Right code → a ticket (and the code can't be used again). */
export async function verifyOtp(requestId: string, code: string): Promise<OtpVerifyResponse> {
  const row = await prisma.otpRequest.findUnique({ where: { id: requestId } });
  if (!row) throw invalid('NOT_FOUND', 'Please request a new code.');
  if (row.usedAt) throw invalid('USED', 'This code was already used. Please request a new one.');
  if (row.expiresAt.getTime() <= Date.now()) {
    throw invalid('EXPIRED', 'This code has expired. Please request a new one.');
  }

  // Count the attempt first, atomically: parallel guesses can't exceed the limit.
  const { count } = await prisma.otpRequest.updateMany({
    where: { id: row.id, usedAt: null, attempts: { lt: OTP_MAX_ATTEMPTS } },
    data: { attempts: { increment: 1 } },
  });
  if (count === 0) {
    throw invalid('TOO_MANY_ATTEMPTS', 'Too many wrong codes. Please request a new one.');
  }

  if (!sameHash(hashCode(code), row.codeHash)) {
    const attemptsLeft = Math.max(0, OTP_MAX_ATTEMPTS - (row.attempts + 1));
    throw invalid('WRONG_CODE', "That code doesn't match. Please check the SMS and try again.", {
      attemptsLeft,
    });
  }

  const used = await prisma.otpRequest.updateMany({
    where: { id: row.id, usedAt: null },
    data: { usedAt: new Date() },
  });
  if (used.count === 0)
    throw invalid('USED', 'This code was already used. Please request a new one.');

  return { otpTicket: await signOtpTicket(row.phone), expiresInSec: OTP_TICKET_TTL_SECONDS };
}

/**
 * Token creation's phone check (Phase 3.3). With a ticket: it must be valid and for this phone,
 * and the token is marked verified. Without one: allowed only when OTP isn't required.
 */
export async function checkOtpTicket(
  ticket: string | undefined,
  phone: string,
  required: boolean,
): Promise<{ phoneVerified: boolean }> {
  if (!ticket) {
    if (required) {
      throw new AppError('OTP_REQUIRED', 401, 'Please verify your mobile number first.');
    }
    return { phoneVerified: false };
  }
  if ((await verifiedPhone(ticket)) !== phone) throw ticketInvalid();
  return { phoneVerified: true };
}

const ticketInvalid = () =>
  new AppError('OTP_INVALID', 401, 'Your number verification has expired. Please verify it again.');

/** The phone an OTP ticket proves, or 401 OTP_INVALID. */
export async function verifiedPhone(ticket: string): Promise<string> {
  const phone = await verifyOtpTicket(ticket);
  if (!phone) throw ticketInvalid();
  return phone;
}
