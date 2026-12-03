import {
  maskPhone,
  type PublicQueueSnapshot,
  type QueueTokenRef,
  type StaffQueueSnapshot,
  type StaffTokenRow,
  type TokenStatus,
} from '@clinicq/shared';
import type { Token } from '@prisma/client';
import type { prisma, Tx } from '../../db/prisma';
import { notFound } from '../../lib/errors';
import { readActionMeta } from './queues.meta';

type Db = Tx | typeof prisma;

/** How long a staff action can be undone (D-04). */
export const UNDO_WINDOW_MS = 30_000;

type CallOrderFields = Pick<Token, 'isPriority' | 'recalledAt' | 'tokenNo'>;

/**
 * Call order (D-02, D-08): priority first, then recalled tokens (earliest recall first),
 * then token number. Same order as `CALL_ORDER` below, which the database uses.
 */
export function compareCallOrder(a: CallOrderFields, b: CallOrderFields) {
  if (a.isPriority !== b.isPriority) return a.isPriority ? -1 : 1;
  const ra = a.recalledAt?.getTime() ?? Infinity;
  const rb = b.recalledAt?.getTime() ?? Infinity;
  if (ra !== rb) return ra - rb;
  return a.tokenNo - b.tokenNo;
}

/** Prisma `orderBy` for "who is called next". Keep in step with `compareCallOrder`. */
export const CALL_ORDER = [
  { isPriority: 'desc' as const },
  { recalledAt: { sort: 'asc' as const, nulls: 'last' as const } },
  { tokenNo: 'asc' as const },
];

/** Staff list order: the called token, the waiting line in call order, then the rest. */
const STATUS_RANK: Record<TokenStatus, number> = {
  CALLED: 0,
  WAITING: 1,
  SKIPPED: 2,
  DONE: 3,
  CANCELLED: 4,
};

function compareStaffRows(a: Token, b: Token) {
  if (a.status !== b.status) return STATUS_RANK[a.status] - STATUS_RANK[b.status];
  return a.status === 'WAITING' ? compareCallOrder(a, b) : a.tokenNo - b.tokenNo;
}

const ref = (t: Token): QueueTokenRef => ({ tokenNo: t.tokenNo, isPriority: t.isPriority });

/**
 * Both views of one queue day, read in one go. Pass `tx` to read inside a transaction
 * (e.g. the fresh state returned with a 409 STALE_STATE).
 */
export async function buildSnapshots(
  db: Db,
  queueDayId: string,
  now: Date = new Date(),
): Promise<{ staff: StaffQueueSnapshot; public: PublicQueueSnapshot }> {
  const queue = await db.queueDay.findUnique({
    where: { id: queueDayId },
    include: { doctor: { select: { name: true, avgConsultMinutes: true } }, tokens: true },
  });
  if (!queue) throw notFound('Queue');

  const tokens = [...queue.tokens].sort(compareStaffRows);
  const waiting = tokens.filter((t) => t.status === 'WAITING'); // already in call order
  const called = tokens.find((t) => t.status === 'CALLED') ?? null;

  const publicSnapshot: PublicQueueSnapshot = {
    queueDayId: queue.id,
    doctorId: queue.doctorId,
    doctorName: queue.doctor.name,
    status: queue.status,
    version: queue.version,
    current: called ? ref(called) : null,
    next: waiting.slice(0, 3).map(ref),
    waitingCount: waiting.length,
    // Replaced by the rolling average in 1.6.
    avgConsultMinutes: queue.doctor.avgConsultMinutes,
  };

  const staff: StaffQueueSnapshot = {
    ...publicSnapshot,
    tokens: tokens.map(staffRow),
    undoable: await findUndoable(db, queue.id, queue.version, now),
  };
  return { staff, public: publicSnapshot };
}

export async function buildStaffSnapshot(db: Db, queueDayId: string, now: Date = new Date()) {
  return (await buildSnapshots(db, queueDayId, now)).staff;
}

function staffRow(t: Token): StaffTokenRow {
  return {
    id: t.id,
    tokenNo: t.tokenNo,
    patientName: t.patientName,
    phoneMasked: t.patientPhone ? maskPhone(t.patientPhone) : '',
    source: t.source,
    status: t.status,
    isPriority: t.isPriority,
    createdAt: t.createdAt.toISOString(),
    calledAt: t.calledAt?.toISOString() ?? null,
    recalledAt: t.recalledAt?.toISOString() ?? null,
  };
}

/**
 * The staff action that Undo would reverse right now, if any (D-04): the latest action,
 * by a staff member, that produced the queue's current version, less than 30 s ago.
 */
async function findUndoable(db: Db, queueDayId: string, version: number, now: Date) {
  // All events of one action share its version. Call next writes two (DONE for the previous
  // token, CALLED for the new one); name the action after the token it called.
  const group = await db.event.findMany({
    where: {
      queueDayId,
      queueVersion: version,
      actorStaffId: { not: null },
      at: { gt: new Date(now.getTime() - UNDO_WINDOW_MS) },
    },
    orderBy: [{ at: 'asc' }, { id: 'asc' }],
  });
  const event = group.find((e) => e.type === 'CALLED') ?? group[0];
  const meta = event && readActionMeta(event.meta);
  if (!event || !meta || meta.action === 'UNDO') return null;
  return {
    eventId: event.id,
    label: undoLabel(meta.action, meta.tokenNo),
    expiresAt: new Date(event.at.getTime() + UNDO_WINDOW_MS).toISOString(),
  };
}

function undoLabel(action: string, tokenNo: number | undefined) {
  const no = tokenNo === undefined ? '' : ` #${tokenNo}`;
  switch (action) {
    case 'CALL_NEXT':
      return tokenNo === undefined ? 'Call next' : `Call${no}`;
    case 'SKIP':
      return `Skip${no}`;
    case 'RECALL':
      return `Recall${no}`;
    case 'DONE':
      return `Done${no}`;
    case 'PAUSE':
      return 'Pause';
    case 'RESUME':
      return 'Resume';
    case 'CLOSE':
      return 'Close day';
    default:
      return action;
  }
}
