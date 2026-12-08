import { z } from 'zod';
import { PhoneSchema } from './phone';

/** Seconds before the page offers "Resend code". */
export const OTP_RESEND_AFTER_SEC = 30;
export const OTP_CODE_LENGTH = 6;

/** POST /public/otp/send */
export const OtpSendInput = z.object({ phone: PhoneSchema });
export type OtpSendInput = z.infer<typeof OtpSendInput>;

export interface OtpSendResponse {
  requestId: string;
  expiresInSec: number;
  resendAfterSec: number;
}

/** POST /public/otp/verify */
export const OtpVerifyInput = z.object({
  requestId: z.uuid(),
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'Enter the 6-digit code'),
});
export type OtpVerifyInput = z.infer<typeof OtpVerifyInput>;

export interface OtpVerifyResponse {
  /** Proof the phone was verified; send it as `otpTicket` when taking a token (10 min). */
  otpTicket: string;
  expiresInSec: number;
}

/** `details.reason` of a 400 OTP_INVALID from /public/otp/verify. */
export type OtpInvalidReason =
  'NOT_FOUND' | 'WRONG_CODE' | 'EXPIRED' | 'USED' | 'TOO_MANY_ATTEMPTS';

/** POST /public/clinics/:slug/find-tokens — "Find my token" (Phase 3.4, D-33). */
export const FindTokensInput = z.object({ otpTicket: z.string().min(1) });
export type FindTokensInput = z.infer<typeof FindTokensInput>;

/** GET /test/outbox — messages the test notifier "sent" (end-to-end tests only, D-48). */
export const OutboxQuery = z.object({ to: PhoneSchema });
export type OutboxQuery = z.infer<typeof OutboxQuery>;
