import type { StaffQueueSnapshot, StaffTokenRow } from '@clinicq/shared';

/**
 * Offline queue actions (5.6, F16, D-50): pure logic, no browser APIs.
 *
 * While the panel is Offline, Call next / Done / Skip are not sent: each becomes an outbox
 * action holding the queue version it expects and the patient it expects to change, and the
 * screen shows the predicted queue. On reconnect they are sent in order (`replay`), each with
 * its own `expectedVersion`; the first 409, refusal or unexpected result stops the replay and
 * the rest are dropped — never sent blind against a queue that changed meanwhile.
 */

export type OutboxKind = 'next' | 'done' | 'skip';

export interface OutboxAction {
  id: string;
  queueDayId: string;
  kind: OutboxKind;
  /** next: the patient expected to be called (null: none left); done/skip: the CALLED one. */
  tokenId: string | null;
  tokenNo: number | null;
  /** The queue version this action was decided on (D-01 rule 3). */
  expectedVersion: number;
  /** When it was tapped (ms). */
  createdAt: number;
}

/** Older actions are not sent: calling patients a quarter of an hour late helps nobody. */
export const OUTBOX_MAX_AGE_MS = 15 * 60_000;
/** More taps than this while offline are refused; something is wrong with the connection. */
export const OUTBOX_MAX = 20;

export const OUTBOX_PATH: Record<OutboxKind, (a: OutboxAction) => string> = {
  next: (a) => `/queues/${a.queueDayId}/next`,
  done: (a) => `/tokens/${a.tokenId}/done`,
  skip: (a) => `/tokens/${a.tokenId}/skip`,
};

const ref = (t: StaffTokenRow) => ({ tokenNo: t.tokenNo, isPriority: t.isPriority });

/**
 * What an action does to the queue, by the server's rules (queues.actions.ts): Call next →
 * the CALLED patient DONE, the first WAITING (tokens come in call order, D-02) CALLED; Done →
 * DONE; Skip → SKIPPED. Null when the action would change nothing or the server would refuse it.
 */
export function predict(
  snap: StaffQueueSnapshot,
  kind: OutboxKind,
  now: number,
): { snap: StaffQueueSnapshot; tokenId: string | null; tokenNo: number | null } | null {
  if (snap.status === 'CLOSED') return null;
  const called = snap.tokens.find((t) => t.status === 'CALLED') ?? null;
  const waiting = snap.tokens.filter((t) => t.status === 'WAITING');
  const calledAt = new Date(now).toISOString();

  let tokens: StaffTokenRow[];
  let target: StaffTokenRow | null;
  if (kind === 'next') {
    if (snap.status === 'PAUSED' || (!called && waiting.length === 0)) return null;
    target = waiting[0] ?? null;
    tokens = snap.tokens.map((t) => {
      if (t.id === called?.id) return { ...t, status: 'DONE' };
      if (t.id === target?.id) return { ...t, status: 'CALLED', calledAt };
      return t;
    });
  } else {
    if (!called) return null;
    target = called;
    const status = kind === 'done' ? 'DONE' : 'SKIPPED';
    tokens = snap.tokens.map((t) => (t.id === called.id ? { ...t, status } : t));
  }

  const stillWaiting = tokens.filter((t) => t.status === 'WAITING');
  const nowCalled = tokens.find((t) => t.status === 'CALLED') ?? null;
  return {
    snap: {
      ...snap,
      tokens,
      version: snap.version + 1,
      current: nowCalled ? ref(nowCalled) : null,
      next: stillWaiting.slice(0, Math.max(snap.next.length, 3)).map(ref),
      waitingCount: stillWaiting.length,
      undoable: null,
    },
    tokenId: target?.id ?? null,
    tokenNo: target?.tokenNo ?? null,
  };
}

/** The queue as the screen shows it: the server's snapshot plus the actions not sent yet. */
export function applyPending(
  snap: StaffQueueSnapshot,
  actions: readonly OutboxAction[],
): StaffQueueSnapshot {
  let shown = snap;
  for (const a of actions) {
    const p = predict(shown, a.kind, a.createdAt);
    if (!p) break;
    shown = p.snap;
  }
  return shown;
}

/** An outbox action for a tap on `shown` (the screen's queue), or null if it does nothing. */
export function makeAction(
  shown: StaffQueueSnapshot,
  kind: OutboxKind,
  now: number,
  id: string,
): OutboxAction | null {
  const p = predict(shown, kind, now);
  if (!p) return null;
  return {
    id,
    queueDayId: shown.queueDayId,
    kind,
    tokenId: p.tokenId,
    tokenNo: p.tokenNo,
    expectedVersion: shown.version,
    createdAt: now,
  };
}

export function actionLabel(a: OutboxAction): string {
  const name = { next: 'Call next', done: 'Done', skip: 'Skip' }[a.kind];
  return a.tokenNo === null ? name : `${name} (#${a.tokenNo})`;
}

/** Did the server do what this action predicted? */
function matches(a: OutboxAction, snap: StaffQueueSnapshot): boolean {
  if (snap.version !== a.expectedVersion + 1) return false;
  if (a.kind === 'next') {
    const called = snap.tokens.find((t) => t.status === 'CALLED');
    return (called?.id ?? null) === a.tokenId;
  }
  const token = snap.tokens.find((t) => t.id === a.tokenId);
  return token?.status === (a.kind === 'done' ? 'DONE' : 'SKIPPED');
}

export type ReplayResult =
  | { ok: true; snap: StaffQueueSnapshot | null }
  | {
      ok: false;
      /**
       * stale: 409, the queue changed meanwhile · mismatch: the server did something else ·
       * rejected: refused (paused, invalid state…) · expired: too old · network: still offline ·
       * unauthorized: session gone.
       */
      reason: 'stale' | 'mismatch' | 'rejected' | 'expired' | 'network' | 'unauthorized';
      /** Actions not applied, in order. With `network` they stay queued; otherwise dropped. */
      unsent: OutboxAction[];
      /** The server's state, when the failure carried one. */
      fresh?: StaffQueueSnapshot;
      message?: string;
    };

interface ErrorLike {
  code?: string;
  status?: number;
  message?: string;
  details?: unknown;
}

/** Sends `actions` one by one; stops at the first failure or surprise (D-50). */
export async function replay(
  actions: readonly OutboxAction[],
  send: (a: OutboxAction) => Promise<StaffQueueSnapshot>,
  opts: { now: number; onSent: (a: OutboxAction, snap: StaffQueueSnapshot) => void },
): Promise<ReplayResult> {
  let last: StaffQueueSnapshot | null = null;
  for (const [i, a] of actions.entries()) {
    const rest = actions.slice(i);
    if (opts.now - a.createdAt > OUTBOX_MAX_AGE_MS) {
      return { ok: false, reason: 'expired', unsent: rest };
    }
    let snap: StaffQueueSnapshot;
    try {
      snap = await send(a);
    } catch (e) {
      const err = e as ErrorLike;
      if (err.code === 'NETWORK_ERROR') return { ok: false, reason: 'network', unsent: rest };
      if (err.status === 401) return { ok: false, reason: 'unauthorized', unsent: rest };
      if (err.code === 'STALE_STATE') {
        const fresh = (err.details as { snapshot?: StaffQueueSnapshot } | undefined)?.snapshot;
        return { ok: false, reason: 'stale', unsent: rest, fresh };
      }
      return { ok: false, reason: 'rejected', unsent: rest, message: err.message };
    }
    opts.onSent(a, snap);
    last = snap;
    if (!matches(a, snap)) {
      return { ok: false, reason: 'mismatch', unsent: actions.slice(i + 1), fresh: snap };
    }
  }
  return { ok: true, snap: last };
}
