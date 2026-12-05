/**
 * Push a queue's new state to everyone watching it (ARCHITECTURE "Real-time", D-05, D-20).
 *
 * Call `publishQueue` only after the transaction has committed — never inside it. It reads the
 * queue fresh, so the payload is whatever is committed now; clients drop older versions.
 */
import { prisma } from '../db/prisma';
import { logger } from '../lib/logger';
import { buildSnapshots } from '../modules/queues/queues.snapshot';
import { getRealtime } from './io';
import { rooms } from './rooms';

export interface BroadcastOptions {
  /** The token that was just called, for the TV chime. */
  called?: { tokenNo: number; isPriority: boolean } | null;
}

/**
 * Emits `queue:updated` (public room + clinic display), `queue:staff-updated` (staff room) and,
 * when a token was called, `token:called` (public room + clinic display).
 */
export async function broadcastQueue(queueDayId: string, opts: BroadcastOptions = {}) {
  const io = getRealtime();
  if (!io) return;

  const [snapshots, queue] = await Promise.all([
    buildSnapshots(prisma, queueDayId),
    prisma.queueDay.findUnique({
      where: { id: queueDayId },
      select: { doctor: { select: { clinicId: true } } },
    }),
  ]);
  if (!queue) return;

  const publicRooms = [rooms.queue(queueDayId), rooms.display(queue.doctor.clinicId)];
  io.to(publicRooms).emit('queue:updated', snapshots.public);
  io.to(rooms.staff(queueDayId)).emit('queue:staff-updated', snapshots.staff);
  if (opts.called) {
    io.to(publicRooms).emit('token:called', {
      queueDayId,
      tokenNo: opts.called.tokenNo,
      isPriority: opts.called.isPriority,
      doctorName: snapshots.public.doctorName,
    });
  }
}

/** Fire-and-forget `broadcastQueue` for routes, after commit (D-20): never fails the request. */
export function publishQueue(queueDayId: string, opts: BroadcastOptions = {}) {
  broadcastQueue(queueDayId, opts).catch((err: unknown) => {
    logger.error({ err, queueDayId }, 'queue broadcast failed');
  });
}
