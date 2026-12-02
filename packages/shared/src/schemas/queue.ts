import { z } from 'zod';

/** Every staff queue action carries the queue version the client last saw (D-01). */
export const QueueActionInput = z.object({
  expectedVersion: z.number().int().min(0),
});
export type QueueActionInput = z.infer<typeof QueueActionInput>;

export const UndoInput = QueueActionInput.extend({
  eventId: z.uuid(),
});
export type UndoInput = z.infer<typeof UndoInput>;
