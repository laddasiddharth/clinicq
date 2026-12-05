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

/** Socket `join` / `leave` (API.md "Socket.IO"). Validated on the server (D-19). */
export const JoinRoomInput = z.discriminatedUnion('room', [
  z.object({ room: z.literal('queue'), queueDayId: z.uuid() }),
  z.object({ room: z.literal('staff'), queueDayId: z.uuid() }),
  z.object({ room: z.literal('display'), clinicSlug: z.string().trim().min(1).max(100) }),
]);
export type JoinRoomInput = z.infer<typeof JoinRoomInput>;

/** Why a socket `join` was refused (D-19). */
export type JoinError = 'BAD_REQUEST' | 'NOT_FOUND' | 'UNAUTHORIZED' | 'FORBIDDEN' | 'INTERNAL';
export type JoinAck = { ok: true } | { ok: false; error: JoinError };
