import { QueueStatus } from '@clinicq/shared';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';

/**
 * The `meta` every staff queue action stores on its events: what was done and what the queue
 * looked like before, so Undo (D-04) can put it back.
 */
export const ActionMeta = z.object({
  action: z.string(),
  prevQueue: z.object({ status: QueueStatus, currentTokenNo: z.number().int() }).optional(),
  tokenNo: z.number().int().optional(),
  /** Recall overwrites recalledAt; Undo restores this (ISO string or null). */
  prevRecalledAt: z.string().nullable().optional(),
});
export type ActionMeta = z.infer<typeof ActionMeta>;

/** Parsed action meta, or null for events that aren't staff actions (e.g. day_end cleanup). */
export function readActionMeta(meta: Prisma.JsonValue | null): ActionMeta | null {
  const parsed = ActionMeta.safeParse(meta);
  return parsed.success ? parsed.data : null;
}
