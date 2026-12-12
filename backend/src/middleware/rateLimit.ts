import type { RequestHandler } from 'express';
import { type IncrementResponse, type Options, rateLimit } from 'express-rate-limit';
import { RedisStore } from 'rate-limit-redis';
import { AppError } from '../lib/errors';
import { logger } from '../lib/logger';
import { getRedis, readyWithin, redisErrorText, type Redis } from '../lib/redis';

export interface RateLimitOptions {
  /** false turns every limiter into a no-op (concurrency tests send many requests from one IP). */
  enabled?: boolean;
  /**
   * Where counts live. Default: the shared client when REDIS_URL is set (counts shared by every
   * instance, D-39), else this process's memory. `null` forces memory.
   */
  redis?: Redis | null;
}

/** Redis key prefix of a limiter: `cq:rl:<name>:<ip>`. */
export const rateLimitPrefix = (name: string) => `cq:rl:${name}:`;

/**
 * Redis store that lets a request through when Redis is down or slow (D-39), logging one
 * warning per limiter per minute instead of a stack trace per request.
 */
class LenientRedisStore extends RedisStore {
  private lastWarn = 0;

  constructor(
    private readonly limiter: string,
    redis: Redis,
  ) {
    super({
      prefix: rateLimitPrefix(limiter),
      // The store loads its scripts at boot, while the connection is still opening: wait for
      // that once; a Redis that is down fails at once, one that hangs after 500 ms. The cast:
      // node-redis types replies wider than the store's RedisReply.
      sendCommand: async (...args: string[]) => {
        await readyWithin(redis, 500);
        return (await redis.sendCommand(args, { timeout: 500, rejectInFlight: true })) as never;
      },
    });
  }

  private warn(err: unknown) {
    if (Date.now() - this.lastWarn < 60_000) return;
    this.lastWarn = Date.now();
    logger.warn(
      { limiter: this.limiter, err: redisErrorText(err) },
      'rate limit store unavailable, not limiting',
    );
  }

  // Scripts that fail to load here are loaded again on the next increment.
  override async init(options: Options): Promise<void> {
    await super.init(options).catch((err: unknown) => this.warn(err));
  }

  override async increment(key: string): Promise<IncrementResponse> {
    try {
      return await super.increment(key);
    } catch (err) {
      this.warn(err);
      // One hit (express-rate-limit requires ≥ 1) never reaches a limit.
      return { totalHits: 1, resetTime: new Date(Date.now() + this.windowMs) };
    }
  }
}

/**
 * Per-IP limiter that answers in the standard error shape (D-12).
 * Create limiters inside router factories so each app instance (and each test) starts fresh.
 */
export function createRateLimiter(
  opts: {
    name: string;
    windowMs: number;
    limit: number;
    message: string;
    /** Count only requests that fail (status >= 400), e.g. wrong passwords (D-51). */
    skipSuccessfulRequests?: boolean;
  },
  { enabled = true, redis = getRedis() }: RateLimitOptions = {},
): RequestHandler {
  if (!enabled) return (_req, _res, next) => next();
  return rateLimit({
    windowMs: opts.windowMs,
    limit: opts.limit,
    skipSuccessfulRequests: opts.skipSuccessfulRequests ?? false,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    store: redis ? new LenientRedisStore(opts.name, redis) : undefined,
    // Belt and braces for the store's other calls (decrement, reset): never fail a request.
    passOnStoreError: true,
    handler: (_req, _res, next) => {
      next(new AppError('RATE_LIMITED', 429, opts.message));
    },
  });
}
