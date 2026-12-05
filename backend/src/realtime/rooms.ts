/**
 * Room names and the `join` / `leave` handlers (D-05, D-19).
 *
 * - `queue:{queueDayId}`        public: numbers and counts only — anyone may join.
 * - `queue:{queueDayId}:staff`  names + masked phones — staff of that clinic (DOCTOR: own queue).
 * - `clinic:{clinicId}:display` waiting-room TV — joined by clinic slug, public data only.
 */
import {
  type ClientToServerEvents,
  type JoinAck,
  type JoinError,
  JoinRoomInput,
  type ServerToClientEvents,
} from '@clinicq/shared';
import type { Socket } from 'socket.io';
import { prisma } from '../db/prisma';
import { AppError, notFound, unauthorized } from '../lib/errors';
import { logger } from '../lib/logger';
import { assertQueueDayInClinic } from '../middleware/scopeClinic';
import type { SocketData } from './io';

export const rooms = {
  queue: (queueDayId: string) => `queue:${queueDayId}`,
  staff: (queueDayId: string) => `queue:${queueDayId}:staff`,
  display: (clinicId: string) => `clinic:${clinicId}:display`,
};

type AppSocket = Socket<
  ClientToServerEvents,
  ServerToClientEvents,
  Record<string, never>,
  SocketData
>;

const JOIN_ERRORS = new Set<JoinError>(['NOT_FOUND', 'UNAUTHORIZED', 'FORBIDDEN']);

async function displayRoom(clinicSlug: string) {
  const clinic = await prisma.clinic.findUnique({
    where: { slug: clinicSlug },
    select: { id: true },
  });
  if (!clinic) throw notFound('Clinic');
  return rooms.display(clinic.id);
}

/** The room a valid join request maps to, after the access checks. Throws AppError. */
async function roomFor(socket: AppSocket, req: JoinRoomInput): Promise<string> {
  switch (req.room) {
    case 'queue': {
      const queue = await prisma.queueDay.findUnique({
        where: { id: req.queueDayId },
        select: { id: true },
      });
      if (!queue) throw notFound('Queue');
      return rooms.queue(queue.id);
    }
    case 'staff': {
      const staff = socket.data.staff;
      if (!staff) throw unauthorized();
      const queue = await assertQueueDayInClinic(staff, req.queueDayId);
      return rooms.staff(queue.id);
    }
    case 'display':
      return displayRoom(req.clinicSlug);
  }
}

export function registerRoomHandlers(socket: AppSocket) {
  // Payloads are typed for clients but untrusted here: re-validate everything (rule 8).
  socket.on('join', async (raw: unknown, ack?: unknown) => {
    const reply = (res: JoinAck) => {
      if (typeof ack === 'function') ack(res);
    };
    const parsed = JoinRoomInput.safeParse(raw);
    if (!parsed.success) return reply({ ok: false, error: 'BAD_REQUEST' });
    try {
      await socket.join(await roomFor(socket, parsed.data));
      reply({ ok: true });
    } catch (err) {
      if (err instanceof AppError && JOIN_ERRORS.has(err.code as JoinError)) {
        return reply({ ok: false, error: err.code as JoinError });
      }
      logger.error({ err, socket: socket.id }, 'socket join failed');
      reply({ ok: false, error: 'INTERNAL' });
    }
  });

  socket.on('leave', async (raw: unknown) => {
    const parsed = JoinRoomInput.safeParse(raw);
    if (!parsed.success) return;
    const req = parsed.data;
    try {
      // Leaving needs no access check: leaving a room you're not in does nothing.
      const room =
        req.room === 'queue'
          ? rooms.queue(req.queueDayId)
          : req.room === 'staff'
            ? rooms.staff(req.queueDayId)
            : await displayRoom(req.clinicSlug);
      await socket.leave(room);
    } catch (err) {
      if (!(err instanceof AppError))
        logger.error({ err, socket: socket.id }, 'socket leave failed');
    }
  });
}
