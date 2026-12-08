/**
 * Staff queue actions (Phase 1.5): call next, skip, recall, done, pause, resume, close, undo.
 *
 * Every action runs through `withQueueLock`, which applies the ground rules (docs/ARCHITECTURE.md) in one place:
 *  1. One transaction, `SELECT … FOR UPDATE` on the queue_days row (D-01). Actions on one queue
 *     run one at a time; two "Call next" taps can never call two patients.
 *  2. If the action is already done (Done on a DONE token, Pause on a paused queue) → 200 with
 *     the current state, no version check. A double tap after a slow network is harmless.
 *  3. `expectedVersion` ≠ current version → 409 STALE_STATE with the fresh snapshot.
 *  4. Apply. Every change writes an event (fromStatus/toStatus); all events of one action carry
 *     the new queue version and the queue's previous state, which Undo uses.
 *  5. version + 1 (only if something changed).
 */
import type { QueueStatus, StaffQueueSnapshot, TokenStatus } from '@clinicq/shared';
import type { EventType, Prisma } from '@prisma/client';
import { prisma, type Tx } from '../../db/prisma';
import { AppError, notFound } from '../../lib/errors';
import { type ActionMeta, readActionMeta } from './queues.meta';
import { closeDay } from './queues.service';
import { CALL_ORDER } from './queues.order';
import { buildSnapshots, UNDO_WINDOW_MS } from './queues.snapshot';

export interface LockedQueue {
  id: string;
  status: QueueStatus;
  currentTokenNo: number;
  version: number;
}

interface EventInput {
  type: EventType;
  tokenId?: string;
  fromStatus?: TokenStatus;
  toStatus?: TokenStatus;
  /** Merged into the action's meta (action + prevQueue). */
  meta?: Record<string, Prisma.InputJsonValue | null | undefined>;
}

export interface ActionContext {
  tx: Tx;
  queue: LockedQueue;
  now: Date;
  staffId: string;
  /** The version the queue will have once this action commits. */
  newVersion: number;
  /** Meta that every event of this action carries; use it when writing events yourself. */
  baseMeta: { action: string; prevQueue: { status: QueueStatus; currentTokenNo: number } };
  /** Record a change (written as an event with this action's meta and version). */
  emit(event: EventInput): void;
  /** For changes whose events were written another way (closeDay). */
  markChanged(): void;
}

export interface QueueActionResult {
  snapshot: StaffQueueSnapshot;
  /** Set when a token was called, for the TV chime / notifications (Phase 2). */
  called: { tokenNo: number; isPriority: boolean } | null;
}

export interface WithQueueLockOptions {
  queueDayId: string;
  expectedVersion: number;
  staffId: string;
  action: string;
  now?: Date;
  /** Return true when the action has nothing to do (idempotent repeat). Runs before the version check. */
  isNoop?: (ctx: Pick<ActionContext, 'tx' | 'queue'>) => Promise<boolean> | boolean;
  apply: (ctx: ActionContext) => Promise<QueueActionResult['called'] | void>;
}

export async function withQueueLock(opts: WithQueueLockOptions): Promise<QueueActionResult> {
  const now = opts.now ?? new Date();
  return prisma.$transaction(
    async (tx) => {
      const [row] = await tx.$queryRaw<
        { id: string; status: QueueStatus; current_token_no: number; version: number }[]
      >`SELECT id, status, current_token_no, version FROM queue_days
        WHERE id = ${opts.queueDayId} FOR UPDATE`;
      if (!row) throw notFound('Queue');
      const queue: LockedQueue = {
        id: row.id,
        status: row.status,
        currentTokenNo: row.current_token_no,
        version: row.version,
      };

      if (opts.isNoop && (await opts.isNoop({ tx, queue }))) {
        return { snapshot: (await buildSnapshots(tx, queue.id, now)).staff, called: null };
      }

      if (queue.version !== opts.expectedVersion) {
        const snapshot = (await buildSnapshots(tx, queue.id, now)).staff;
        throw new AppError('STALE_STATE', 409, 'The queue was updated on another device.', {
          snapshot,
        });
      }

      const newVersion = queue.version + 1;
      const baseMeta = {
        action: opts.action,
        prevQueue: { status: queue.status, currentTokenNo: queue.currentTokenNo },
      };
      const events: Prisma.EventCreateManyInput[] = [];
      let changed = false;
      const ctx: ActionContext = {
        tx,
        queue,
        now,
        staffId: opts.staffId,
        newVersion,
        baseMeta,
        emit(e) {
          changed = true;
          events.push({
            queueDayId: queue.id,
            tokenId: e.tokenId ?? null,
            type: e.type,
            fromStatus: e.fromStatus ?? null,
            toStatus: e.toStatus ?? null,
            meta: { ...baseMeta, ...e.meta },
            queueVersion: newVersion,
            actorStaffId: opts.staffId,
            at: now,
          });
        },
        markChanged() {
          changed = true;
        },
      };

      const called = (await opts.apply(ctx)) ?? null;

      if (changed) {
        if (events.length > 0) await tx.event.createMany({ data: events });
        await tx.$executeRaw`UPDATE queue_days SET version = version + 1 WHERE id = ${queue.id}`;
      }
      return { snapshot: (await buildSnapshots(tx, queue.id, now)).staff, called };
    },
    // Many taps on one queue line up on the row lock; give them time.
    { maxWait: 10_000, timeout: 15_000 },
  );
}

export interface ActionInput {
  queueDayId: string;
  expectedVersion: number;
  staffId: string;
  now?: Date;
}
export interface TokenActionInput extends ActionInput {
  tokenId: string;
}

function assertNotClosed(queue: LockedQueue) {
  if (queue.status === 'CLOSED') {
    throw new AppError('QUEUE_CLOSED', 409, 'The queue is closed for today.');
  }
}

/** Current CALLED → DONE, then the next WAITING in call order → CALLED (D-02, D-07). */
export function callNext(input: ActionInput) {
  return withQueueLock({
    ...input,
    action: 'CALL_NEXT',
    async apply({ tx, queue, now, emit }) {
      assertNotClosed(queue);
      if (queue.status === 'PAUSED') {
        throw new AppError('QUEUE_PAUSED', 409, 'The queue is paused. Resume it first.');
      }

      const current = await tx.token.findFirst({
        where: { queueDayId: queue.id, status: 'CALLED' },
      });
      if (current) {
        await tx.token.update({ where: { id: current.id }, data: { status: 'DONE', doneAt: now } });
        emit({
          type: 'DONE',
          tokenId: current.id,
          fromStatus: 'CALLED',
          toStatus: 'DONE',
          meta: { tokenNo: current.tokenNo },
        });
      }

      const next = await tx.token.findFirst({
        where: { queueDayId: queue.id, status: 'WAITING' },
        orderBy: CALL_ORDER,
      });
      if (!next) return null; // "No one waiting." currentTokenNo stays.

      await tx.token.update({
        where: { id: next.id },
        data: { status: 'CALLED', calledAt: now, startedAt: now },
      });
      await tx.queueDay.update({ where: { id: queue.id }, data: { currentTokenNo: next.tokenNo } });
      emit({
        type: 'CALLED',
        tokenId: next.id,
        fromStatus: 'WAITING',
        toStatus: 'CALLED',
        meta: { tokenNo: next.tokenNo },
      });
      return { tokenNo: next.tokenNo, isPriority: next.isPriority };
    },
  });
}

async function loadToken(tx: Tx, queueDayId: string, tokenId: string) {
  const token = await tx.token.findUnique({ where: { id: tokenId } });
  if (!token || token.queueDayId !== queueDayId) throw notFound('Token');
  return token;
}

function invalidState(message: string) {
  return new AppError('INVALID_STATE', 409, message);
}

/** No-show: only the CALLED token → SKIPPED. */
export function skip(input: TokenActionInput) {
  return withQueueLock({
    ...input,
    action: 'SKIP',
    isNoop: async ({ tx }) =>
      (await loadToken(tx, input.queueDayId, input.tokenId)).status === 'SKIPPED',
    async apply({ tx, queue, now, emit }) {
      const token = await loadToken(tx, queue.id, input.tokenId);
      if (token.status !== 'CALLED') {
        throw invalidState(
          `Only the called token can be skipped (#${token.tokenNo} is ${token.status}).`,
        );
      }
      await tx.token.update({
        where: { id: token.id },
        data: { status: 'SKIPPED', skippedAt: now },
      });
      emit({
        type: 'SKIPPED',
        tokenId: token.id,
        fromStatus: 'CALLED',
        toStatus: 'SKIPPED',
        meta: { tokenNo: token.tokenNo },
      });
    },
  });
}

/** SKIPPED → WAITING with recalledAt, so it is called before normal waiting tokens (D-02). */
export function recall(input: TokenActionInput) {
  return withQueueLock({
    ...input,
    action: 'RECALL',
    isNoop: async ({ tx }) => {
      const token = await loadToken(tx, input.queueDayId, input.tokenId);
      return token.status === 'WAITING' && token.recalledAt !== null;
    },
    async apply({ tx, queue, now, emit }) {
      assertNotClosed(queue);
      const token = await loadToken(tx, queue.id, input.tokenId);
      if (token.status !== 'SKIPPED') {
        throw invalidState(
          `Only skipped tokens can be recalled (#${token.tokenNo} is ${token.status}).`,
        );
      }
      await tx.token.update({
        where: { id: token.id },
        data: { status: 'WAITING', recalledAt: now },
      });
      emit({
        type: 'RECALLED',
        tokenId: token.id,
        fromStatus: 'SKIPPED',
        toStatus: 'WAITING',
        meta: { tokenNo: token.tokenNo, prevRecalledAt: token.recalledAt?.toISOString() ?? null },
      });
    },
  });
}

/** CALLED → DONE. DONE on DONE is a no-op. */
export function done(input: TokenActionInput) {
  return withQueueLock({
    ...input,
    action: 'DONE',
    isNoop: async ({ tx }) =>
      (await loadToken(tx, input.queueDayId, input.tokenId)).status === 'DONE',
    async apply({ tx, queue, now, emit }) {
      const token = await loadToken(tx, queue.id, input.tokenId);
      if (token.status !== 'CALLED') {
        throw invalidState(
          `Only the called token can be marked done (#${token.tokenNo} is ${token.status}).`,
        );
      }
      await tx.token.update({ where: { id: token.id }, data: { status: 'DONE', doneAt: now } });
      emit({
        type: 'DONE',
        tokenId: token.id,
        fromStatus: 'CALLED',
        toStatus: 'DONE',
        meta: { tokenNo: token.tokenNo },
      });
    },
  });
}

/** OPEN → PAUSED. The CALLED token stays CALLED. */
export function pause(input: ActionInput) {
  return withQueueLock({
    ...input,
    action: 'PAUSE',
    isNoop: ({ queue }) => queue.status === 'PAUSED',
    async apply({ tx, queue, emit }) {
      assertNotClosed(queue);
      await tx.queueDay.update({ where: { id: queue.id }, data: { status: 'PAUSED' } });
      emit({ type: 'QUEUE_PAUSED' });
    },
  });
}

/** PAUSED → OPEN. */
export function resume(input: ActionInput) {
  return withQueueLock({
    ...input,
    action: 'RESUME',
    isNoop: ({ queue }) => queue.status === 'OPEN',
    async apply({ tx, queue, emit }) {
      assertNotClosed(queue);
      await tx.queueDay.update({ where: { id: queue.id }, data: { status: 'OPEN' } });
      emit({ type: 'QUEUE_RESUMED' });
    },
  });
}

/** Close the day now: D-11 cleanup (WAITING/SKIPPED → CANCELLED, CALLED → DONE). Undoable. */
export function close(input: ActionInput) {
  return withQueueLock({
    ...input,
    action: 'CLOSE',
    isNoop: ({ queue }) => queue.status === 'CLOSED',
    async apply({ tx, queue, now, staffId, newVersion, baseMeta, markChanged }) {
      await closeDay(tx, queue.id, now, {
        meta: { ...baseMeta, reason: 'staff_closed' },
        actorStaffId: staffId,
        queueVersion: newVersion,
        bumpVersion: false,
      });
      markChanged();
    },
  });
}

/** Which timestamp each status change set, so Undo can clear it. */
function revertData(from: TokenStatus, to: TokenStatus, meta: ActionMeta): Prisma.TokenUpdateInput {
  switch (to) {
    case 'DONE':
      return { status: from, doneAt: null };
    case 'CANCELLED':
      return { status: from, cancelledAt: null };
    case 'SKIPPED':
      return { status: from, skippedAt: null };
    case 'CALLED':
      return { status: from, calledAt: null, startedAt: null };
    case 'WAITING':
      // Recall: SKIPPED → WAITING. Put the previous recalledAt back.
      return {
        status: from,
        recalledAt: meta.prevRecalledAt ? new Date(meta.prevRecalledAt) : null,
      };
  }
}

/**
 * Reverse the last staff action (D-04): only while it produced the current version, only for
 * 30 s, one level deep (an Undo can't be undone).
 */
export function undo(input: ActionInput & { eventId: string }) {
  return withQueueLock({
    ...input,
    action: 'UNDO',
    async apply({ tx, queue, now, emit }) {
      const target = await tx.event.findUnique({ where: { id: input.eventId } });
      if (!target || target.queueDayId !== queue.id) throw notFound('Action');

      const meta = readActionMeta(target.meta);
      const expired = () =>
        new AppError('UNDO_EXPIRED', 409, 'This action can no longer be undone.');
      if (!meta?.prevQueue || meta.action === 'UNDO' || target.actorStaffId === null) {
        throw expired();
      }
      if (target.queueVersion !== queue.version) throw expired(); // something happened since
      if (now.getTime() - target.at.getTime() > UNDO_WINDOW_MS) throw expired();

      const group = await tx.event.findMany({
        where: { queueDayId: queue.id, queueVersion: target.queueVersion },
        orderBy: [{ at: 'desc' }, { id: 'desc' }],
      });
      for (const e of group) {
        if (!e.tokenId || !e.fromStatus || !e.toStatus) continue;
        const eventMeta = readActionMeta(e.meta) ?? meta;
        await tx.token.update({
          where: { id: e.tokenId },
          data: revertData(e.fromStatus, e.toStatus, eventMeta),
        });
        emit({
          type: 'UNDONE',
          tokenId: e.tokenId,
          fromStatus: e.toStatus,
          toStatus: e.fromStatus,
          meta: { tokenNo: eventMeta.tokenNo, undoes: target.id },
        });
      }

      await tx.queueDay.update({
        where: { id: queue.id },
        data: { status: meta.prevQueue.status, currentTokenNo: meta.prevQueue.currentTokenNo },
      });
      emit({ type: 'UNDONE', meta: { undoes: target.id, undoneAction: meta.action } });
    },
  });
}
