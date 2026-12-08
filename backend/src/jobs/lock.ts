import type { Tx } from '../db/prisma';
import { prisma } from '../db/prisma';

/** Advisory-lock keys, one per job (D-38). Any fixed bigint; keep them unique here. */
export const JOB_LOCKS = {
  closeStaleQueues: 4_210_001,
  retention: 4_210_002,
  demoReset: 4_210_003,
} as const;

export type JobResult<T> = { ran: true; result: T } | { ran: false };

/**
 * Runs `fn` only if this process gets the job's advisory lock (D-38); another instance
 * already running it → `{ ran: false }`, and this run is skipped.
 *
 * Transaction-level lock (`pg_try_advisory_xact_lock`): it is held by the transaction's own
 * connection and released on commit or rollback, so it can't leak onto another client
 * through a connection pool (PgBouncer / Neon), the way a session lock could.
 */
export async function withJobLock<T>(
  key: number,
  fn: (tx: Tx) => Promise<T>,
  opts: { timeoutMs?: number } = {},
): Promise<JobResult<T>> {
  return prisma.$transaction(
    async (tx) => {
      const [row] = await tx.$queryRaw<{ locked: boolean }[]>`
        SELECT pg_try_advisory_xact_lock(${key}::bigint) AS locked`;
      if (!row?.locked) return { ran: false as const };
      return { ran: true as const, result: await fn(tx) };
    },
    { maxWait: 10_000, timeout: opts.timeoutMs ?? 120_000 },
  );
}
