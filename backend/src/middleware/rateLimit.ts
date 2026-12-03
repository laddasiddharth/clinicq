import { rateLimit } from 'express-rate-limit';
import { AppError } from '../lib/errors';

/**
 * Per-IP limiter that answers in the standard error shape.
 * In-memory store for Phases 1–3; swapped for a Redis store in Phase 4 (D-12).
 * Create limiters inside router factories so each app instance (and each test) starts fresh.
 */
export function createRateLimiter(opts: { windowMs: number; limit: number; message: string }) {
  return rateLimit({
    windowMs: opts.windowMs,
    limit: opts.limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (_req, _res, next) => {
      next(new AppError('RATE_LIMITED', 429, opts.message));
    },
  });
}
