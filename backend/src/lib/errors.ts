export type ErrorCode =
  | 'VALIDATION_ERROR'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'RATE_LIMITED'
  | 'STALE_STATE'
  | 'INVALID_STATE'
  | 'QUEUE_FULL'
  | 'QUEUE_PAUSED'
  | 'QUEUE_CLOSED'
  | 'OUTSIDE_HOURS'
  | 'DOCTOR_UNAVAILABLE'
  | 'PHONE_LIMIT'
  | 'UNDO_EXPIRED'
  | 'OTP_INVALID'
  | 'OTP_REQUIRED'
  | 'OTP_SEND_FAILED'
  | 'OTP_UNAVAILABLE'
  | 'SLUG_TAKEN'
  | 'EMAIL_TAKEN'
  | 'DOCTOR_LINKED'
  | 'DB_UNAVAILABLE'
  | 'DEMO_LOCKED'
  | 'INTERNAL';

/** Throw this from services; the error middleware turns it into `{ error: { code, message } }`. */
export class AppError extends Error {
  constructor(
    public readonly code: ErrorCode,
    public readonly status: number,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const notFound = (what = 'Resource') => new AppError('NOT_FOUND', 404, `${what} not found`);
export const unauthorized = () => new AppError('UNAUTHORIZED', 401, 'Please log in');
export const forbidden = () => new AppError('FORBIDDEN', 403, 'You do not have access');
