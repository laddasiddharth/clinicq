import type { StaffQueueSnapshot, StaffTokenRow } from '@clinicq/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  actionLabel,
  applyPending,
  makeAction,
  OUTBOX_MAX_AGE_MS,
  type OutboxAction,
  predict,
  replay,
} from './outbox';

const NOW = Date.parse('2026-12-08T10:00:00Z');

function row(tokenNo: number, status: StaffTokenRow['status'], extra: Partial<StaffTokenRow> = {}) {
  return {
    id: `t${tokenNo}`,
    tokenNo,
    patientName: `P${tokenNo}`,
    phoneMasked: '98xxxxx123',
    source: 'QR',
    status,
    isPriority: false,
    createdAt: '2026-12-08T09:00:00Z',
    calledAt: status === 'CALLED' ? '2026-12-08T09:50:00Z' : null,
    recalledAt: null,
    ...extra,
  } satisfies StaffTokenRow;
}

/** Token 10 CALLED, 11–13 WAITING (call order), 9 DONE. */
function snapshot(overrides: Partial<StaffQueueSnapshot> = {}): StaffQueueSnapshot {
  return {
    queueDayId: 'q1',
    doctorId: 'd1',
    doctorName: 'Dr. Rao',
    status: 'OPEN',
    version: 20,
    current: { tokenNo: 10, isPriority: false },
    next: [
      { tokenNo: 11, isPriority: false },
      { tokenNo: 12, isPriority: false },
      { tokenNo: 13, isPriority: false },
    ],
    waitingCount: 3,
    avgConsultMinutes: 8,
    tokens: [
      row(10, 'CALLED'),
      row(11, 'WAITING'),
      row(12, 'WAITING'),
      row(13, 'WAITING'),
      row(9, 'DONE'),
    ],
    undoable: { eventId: 'e1', label: 'Call next', expiresAt: '2026-12-08T10:00:30Z' },
    ...overrides,
  };
}

const status = (s: StaffQueueSnapshot, tokenNo: number) =>
  s.tokens.find((t) => t.tokenNo === tokenNo)?.status;

describe('predict (D-50)', () => {
  it('Call next: the called patient is done and the next in call order is called', () => {
    const p = predict(snapshot(), 'next', NOW)!;
    expect(p.tokenId).toBe('t11');
    expect(status(p.snap, 10)).toBe('DONE');
    expect(status(p.snap, 11)).toBe('CALLED');
    expect(p.snap.tokens.find((t) => t.tokenNo === 11)!.calledAt).toBe(new Date(NOW).toISOString());
    expect(p.snap).toMatchObject({
      version: 21,
      current: { tokenNo: 11 },
      waitingCount: 2,
      undoable: null, // nothing to undo until the server has it
    });
    expect(p.snap.next.map((n) => n.tokenNo)).toEqual([12, 13]);
  });

  it('Call next with nobody waiting finishes the current patient only', () => {
    const s = snapshot({ tokens: [row(10, 'CALLED')], next: [], waitingCount: 0 });
    const p = predict(s, 'next', NOW)!;
    expect(p.tokenId).toBeNull();
    expect(status(p.snap, 10)).toBe('DONE');
    expect(p.snap.current).toBeNull();
  });

  it('nothing to predict: idle queue, paused or closed queue, Done/Skip with nobody called', () => {
    expect(
      predict(snapshot({ tokens: [row(9, 'DONE')], next: [], waitingCount: 0 }), 'next', NOW),
    ).toBeNull();
    expect(predict(snapshot({ status: 'PAUSED' }), 'next', NOW)).toBeNull();
    expect(predict(snapshot({ status: 'CLOSED' }), 'next', NOW)).toBeNull();
    const nobodyCalled = snapshot({ tokens: [row(11, 'WAITING')], current: null });
    expect(predict(nobodyCalled, 'done', NOW)).toBeNull();
    expect(predict(nobodyCalled, 'skip', NOW)).toBeNull();
  });

  it('Done and Skip change only the called patient', () => {
    const done = predict(snapshot(), 'done', NOW)!;
    expect(done.tokenId).toBe('t10');
    expect(status(done.snap, 10)).toBe('DONE');
    expect(status(done.snap, 11)).toBe('WAITING');
    expect(done.snap).toMatchObject({ version: 21, current: null });

    const skip = predict(snapshot(), 'skip', NOW)!;
    expect(status(skip.snap, 10)).toBe('SKIPPED');
  });

  it('follows the call order the server sends (priority first)', () => {
    const s = snapshot({
      tokens: [row(10, 'CALLED'), row(14, 'WAITING', { isPriority: true }), row(11, 'WAITING')],
    });
    expect(predict(s, 'next', NOW)!.tokenId).toBe('t14');
  });
});

describe('applyPending', () => {
  it('stacks queued actions on the server snapshot, each with the version it expects', () => {
    const base = snapshot();
    const a1 = makeAction(base, 'done', NOW, 'a1')!;
    const after1 = applyPending(base, [a1]);
    const a2 = makeAction(after1, 'next', NOW, 'a2')!;
    expect([a1.expectedVersion, a2.expectedVersion]).toEqual([20, 21]);
    expect([a1.tokenNo, a2.tokenNo]).toEqual([10, 11]);

    const shown = applyPending(base, [a1, a2]);
    expect(status(shown, 10)).toBe('DONE');
    expect(status(shown, 11)).toBe('CALLED');
    expect(shown.version).toBe(22);
  });

  it('labels actions for the "not sent yet" bar', () => {
    const base = snapshot();
    expect(actionLabel(makeAction(base, 'next', NOW, 'a')!)).toBe('Call next (#11)');
    expect(actionLabel(makeAction(base, 'done', NOW, 'b')!)).toBe('Done (#10)');
    expect(actionLabel(makeAction(base, 'skip', NOW, 'c')!)).toBe('Skip (#10)');
  });
});

describe('replay (D-50)', () => {
  /** Server stand-in: applies the action to its own state with the same rules. */
  function fakeServer(start: StaffQueueSnapshot) {
    let state = start;
    const send = vi.fn(async (a: OutboxAction) => {
      if (a.expectedVersion !== state.version) {
        throw Object.assign(new Error('stale'), {
          code: 'STALE_STATE',
          status: 409,
          details: { snapshot: state },
        });
      }
      state = predict(state, a.kind, NOW)!.snap;
      return state;
    });
    return {
      send,
      get state() {
        return state;
      },
      set state(s: StaffQueueSnapshot) {
        state = s;
      },
    };
  }

  function queued(base: StaffQueueSnapshot, kinds: OutboxAction['kind'][]) {
    const actions: OutboxAction[] = [];
    for (const [i, kind] of kinds.entries()) {
      actions.push(makeAction(applyPending(base, actions), kind, NOW, `a${i}`)!);
    }
    return actions;
  }

  it('sends every action in order with its expected version', async () => {
    const server = fakeServer(snapshot());
    const actions = queued(snapshot(), ['done', 'next', 'next']);
    const sent: string[] = [];
    const res = await replay(actions, server.send, { now: NOW, onSent: (a) => sent.push(a.id) });

    expect(res).toMatchObject({ ok: true });
    expect(sent).toEqual(['a0', 'a1', 'a2']);
    expect(server.send.mock.calls.map(([a]) => a.expectedVersion)).toEqual([20, 21, 22]);
    expect(status(server.state, 12)).toBe('CALLED');
  });

  it('stops at the first 409 and never sends the rest', async () => {
    const server = fakeServer(snapshot());
    const actions = queued(snapshot(), ['next', 'next']);
    // Another desk called a patient while this one was offline.
    server.state = predict(server.state, 'next', NOW)!.snap;

    const res = await replay(actions, server.send, { now: NOW, onSent: () => {} });

    expect(server.send).toHaveBeenCalledTimes(1);
    expect(res).toMatchObject({ ok: false, reason: 'stale' });
    if (res.ok) return;
    expect(res.unsent.map((a) => a.id)).toEqual(['a0', 'a1']);
    expect(res.fresh?.version).toBe(21);
  });

  it('stops when the server did something other than predicted', async () => {
    const server = fakeServer(snapshot());
    const actions = queued(snapshot(), ['next', 'done']);
    // Same version, but the server calls someone else (e.g. a priority walk-in it knows of).
    server.send.mockImplementationOnce(async () => {
      const s = predict(server.state, 'next', NOW)!.snap;
      server.state = {
        ...s,
        tokens: s.tokens.map((t) =>
          t.tokenNo === 11
            ? { ...t, status: 'WAITING' }
            : t.tokenNo === 12
              ? { ...t, status: 'CALLED' }
              : t,
        ),
      };
      return server.state;
    });

    const res = await replay(actions, server.send, { now: NOW, onSent: () => {} });

    expect(server.send).toHaveBeenCalledTimes(1);
    expect(res).toMatchObject({ ok: false, reason: 'mismatch' });
    if (res.ok) return;
    expect(res.unsent.map((a) => a.id)).toEqual(['a1']); // the first one did happen
  });

  it('keeps everything for later when the network is still down', async () => {
    const send = vi.fn(async () => {
      throw Object.assign(new Error('offline'), { code: 'NETWORK_ERROR', status: 0 });
    });
    const actions = queued(snapshot(), ['next']);
    const res = await replay(actions, send, { now: NOW, onSent: () => {} });
    expect(res).toMatchObject({ ok: false, reason: 'network' });
    if (res.ok) return;
    expect(res.unsent).toHaveLength(1);
  });

  it('does not send actions older than the limit', async () => {
    const server = fakeServer(snapshot());
    const actions = queued(snapshot(), ['next']);
    const res = await replay(actions, server.send, {
      now: NOW + OUTBOX_MAX_AGE_MS + 1,
      onSent: () => {},
    });
    expect(server.send).not.toHaveBeenCalled();
    expect(res).toMatchObject({ ok: false, reason: 'expired' });
  });

  it('stops when the server refuses an action (e.g. queue paused meanwhile)', async () => {
    const send = vi.fn(async () => {
      throw Object.assign(new Error('The queue is paused. Resume it first.'), {
        code: 'QUEUE_PAUSED',
        status: 409,
      });
    });
    const res = await replay(queued(snapshot(), ['next', 'done']), send, {
      now: NOW,
      onSent: () => {},
    });
    expect(res).toMatchObject({
      ok: false,
      reason: 'rejected',
      message: 'The queue is paused. Resume it first.',
    });
    if (res.ok) return;
    expect(res.unsent).toHaveLength(2);
  });
});
