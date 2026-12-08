import type { StaffQueueSnapshot } from '../events/types';
import { z } from 'zod';
import { LOCALES } from '../locales';
import type { TokenStatus } from './enums';
import { PhoneSchema } from './phone';

export const PatientName = z
  .string()
  .trim()
  .min(2, 'Please enter a name')
  .max(60, 'Name is too long')
  .transform((s) => s.replace(/\s+/g, ' '));

/** Patient takes a token from the QR page. otpTicket is required when REQUIRE_OTP is on (D-32). */
/**
 * Which day a patient's token is for (D-40). `today` while the doctor is open takes a token
 * now; `today` before the session opens for tokens, or `tomorrow`, books ahead (source BOOKED).
 */
export const BookingDay = z.enum(['today', 'tomorrow']);
export type BookingDay = z.infer<typeof BookingDay>;

export const CreateTokenInput = z.object({
  patientName: PatientName,
  patientPhone: PhoneSchema,
  otpTicket: z.string().optional(),
  day: BookingDay.default('today'),
  /** The page's language: Telegram alerts use it (D-47). */
  lang: z.enum(LOCALES).default('en'),
});
export type CreateTokenInput = z.infer<typeof CreateTokenInput>;

/** Receptionist adds a walk-in; phone optional, priority for emergencies (D-08). */
export const WalkInInput = z.object({
  patientName: PatientName,
  patientPhone: PhoneSchema.optional(),
  isPriority: z.boolean().default(false),
});
export type WalkInInput = z.infer<typeof WalkInInput>;

/** Normalized name used for duplicate detection (D-03). */
export const normalizeName = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase();

/** Max active tokens one phone number may hold per clinic per day (D-03). */
export const MAX_ACTIVE_TOKENS_PER_PHONE = 3;

export interface IssuedToken {
  id: string;
  tokenNo: number;
  isPriority: boolean;
  status: TokenStatus;
  queueDayId: string;
}

/** POST /public/doctors/:doctorId/tokens. The patient page then loads /public/tokens/:id. */
export interface IssueTokenResponse {
  token: IssuedToken;
  /** true when an identical active token already existed and was returned instead (D-03). */
  existing: boolean;
}

/** POST /doctors/:id/tokens (staff walk-in). */
export interface WalkInResponse extends IssueTokenResponse {
  /** true when this walk-in took the queue past the doctor's daily limit (allowed for staff). */
  overLimit: boolean;
  /** The doctor's queue after the walk-in, so the panel can redraw without a second request. */
  snapshot: StaffQueueSnapshot;
}
