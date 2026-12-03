import type { StaffQueueSnapshot } from '@clinicq/shared';
import request, { type Response } from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { afterAll, beforeEach, expect, it } from 'vitest';
import { describeDb, resetDb } from '../../../test/db';
import { createClinic, createDoctor, createStaff } from '../../../test/factories';
import { loginAs } from '../../../test/http';
import { createApp } from '../../app';
import { prisma } from '../../db/prisma';
import type { AppError } from '../../lib/errors';
import { callNext } from './queues.actions';

describeDb('queue actions', () => {
  const app = createApp({ rateLimits: { enabled: false } });

  beforeEach(resetDb);
  afterAll(() => prisma.$disconnect());

  /** A clinic with one doctor, a logged-in receptionist and `n` walk-in tokens. */
  async function setup(n = 0) {
    const clinic = await createClinic();
    const doctor = await createDoctor(clinic.id, 'Dr. Rao', { alwaysOpen: true });
    const desk = await createStaff(clinic.id, 'RECEPTIONIST');
    const agent = await loginAs(app, desk.email);
    for (let i = 1; i <= n; i++) await walkIn(agent, doctor.id, `Patient ${i}`);
    const snap = await today(agent, doctor.id);
    return { clinic, doctor, agent, queueDayId: snap.queueDayId, snap };
  }

  async function walkIn(agent: TestAgent, doctorId: string, name: string, isPriority = false) {
    const res = await agent
      .post(`/doctors/${doctorId}/tokens`)
      .send({ patientName: name, isPriority });
    expect(res.status).toBe(201);
    return res.body.snapshot as StaffQueueSnapshot;
  }

  async function today(agent: TestAgent, doctorId: string) {
    const res = await agent.get(`/doctors/${doctorId}/today`);
    expect(res.status).toBe(200);
    return res.body as StaffQueueSnapshot;
  }

  const post = (agent: TestAgent, path: string, expectedVersion: number, extra = {}) =>
    agent.post(path).send({ expectedVersion, ...extra });

  const ok = (res: Response) => {
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body as StaffQueueSnapshot;
  };

  const tokenByNo = (snap: StaffQueueSnapshot, no: number) => {
    const t = snap.tokens.find((x) => x.tokenNo === no);
    if (!t) throw new Error(`token #${no} not in snapshot`);
    return t;
  };

  // ── concurrency ──────────────────────────────────────────────────────────

  it('20 parallel call-next with the same version → exactly 1 succeeds, one patient called', async () => {
    const { agent, queueDayId, snap } = await setup(5);

    const responses = await Promise.all(
      Array.from({ length: 20 }, () => post(agent, `/queues/${queueDayId}/next`, snap.version)),
    );

    const statuses = responses.map((r) => r.status);
    expect(statuses.filter((s) => s === 200)).toHaveLength(1);
    expect(statuses.filter((s) => s === 409)).toHaveLength(19);
    for (const r of responses.filter((x) => x.status === 409)) {
      expect(r.body.error.code).toBe('STALE_STATE');
      expect(r.body.error.details.snapshot.queueDayId).toBe(queueDayId);
    }

    const called = await prisma.token.findMany({ where: { queueDayId, status: 'CALLED' } });
    expect(called.map((t) => t.tokenNo)).toEqual([1]);
    expect(await prisma.token.count({ where: { queueDayId, status: 'DONE' } })).toBe(0);
    const queue = await prisma.queueDay.findUniqueOrThrow({ where: { id: queueDayId } });
    expect(queue).toMatchObject({ version: snap.version + 1, currentTokenNo: 1 });
    expect(await prisma.event.count({ where: { queueDayId, type: 'CALLED' } })).toBe(1);
  });

  it('20 parallel callNext calls at the service level → exactly 1 succeeds', async () => {
    // Same race without HTTP in between, so the 20 transactions really overlap. Over HTTP the
    // requests arrive spread out enough that this passes even without the row lock; here,
    // removing FOR UPDATE lets ~17 of 20 "succeed" (checked by hand when writing this).
    const { agent, queueDayId, snap } = await setup(5);
    const staffId = (await agent.get('/auth/me')).body.staff.id as string;

    const results = await Promise.allSettled(
      Array.from({ length: 20 }, () =>
        callNext({ queueDayId, expectedVersion: snap.version, staffId }),
      ),
    );

    const failures = results.filter((r) => r.status === 'rejected');
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const f of failures) expect((f.reason as AppError).code).toBe('STALE_STATE');
    const called = await prisma.token.findMany({
      where: { queueDayId, status: { not: 'WAITING' } },
    });
    expect(called.map((t) => [t.tokenNo, t.status])).toEqual([[1, 'CALLED']]);
    const queue = await prisma.queueDay.findUniqueOrThrow({ where: { id: queueDayId } });
    expect(queue.version).toBe(snap.version + 1);
  });

  it('20 sequential call-next with fresh versions → each token called once, in order', async () => {
    const { agent, queueDayId, snap } = await setup(20);
    let version = snap.version;
    const calledOrder: number[] = [];

    for (let i = 0; i < 20; i++) {
      const s = ok(await post(agent, `/queues/${queueDayId}/next`, version));
      expect(s.version).toBe(version + 1);
      version = s.version;
      calledOrder.push(s.current!.tokenNo);
    }
    expect(calledOrder).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));

    // One more: last CALLED → DONE, nobody waiting.
    const last = ok(await post(agent, `/queues/${queueDayId}/next`, version));
    expect(last.current).toBeNull();
    expect(last.waitingCount).toBe(0);
    expect(await prisma.token.count({ where: { queueDayId, status: 'DONE' } })).toBe(20);
    expect(await prisma.event.count({ where: { queueDayId, type: 'CALLED' } })).toBe(20);
  });

  it('a stale version gets 409 with the fresh snapshot', async () => {
    const { agent, queueDayId, snap } = await setup(2);
    ok(await post(agent, `/queues/${queueDayId}/next`, snap.version));

    const res = await post(agent, `/queues/${queueDayId}/next`, snap.version);
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({
      code: 'STALE_STATE',
      message: 'The queue was updated on another device.',
    });
    expect(res.body.error.details.snapshot).toMatchObject({
      version: snap.version + 1,
      current: { tokenNo: 1 },
    });
  });

  // ── call order ───────────────────────────────────────────────────────────

  it('a priority walk-in is called before lower numbers', async () => {
    const { agent, doctor, queueDayId } = await setup(3);
    await walkIn(agent, doctor.id, 'Emergency', true); // #4, priority
    const snap = await today(agent, doctor.id);
    expect(snap.next.map((t) => t.tokenNo)).toEqual([4, 1, 2]);

    const s = ok(await post(agent, `/queues/${queueDayId}/next`, snap.version));
    expect(s.current).toEqual({ tokenNo: 4, isPriority: true });
  });

  it('a recalled token is called before normal waiting tokens', async () => {
    const { agent, queueDayId, snap } = await setup(4);
    let s = ok(await post(agent, `/queues/${queueDayId}/next`, snap.version)); // #1 called
    const t1 = tokenByNo(s, 1);
    s = ok(await post(agent, `/tokens/${t1.id}/skip`, s.version)); // #1 no-show
    expect(tokenByNo(s, 1).status).toBe('SKIPPED');
    expect(s.current).toBeNull();
    s = ok(await post(agent, `/queues/${queueDayId}/next`, s.version)); // #2 called
    s = ok(await post(agent, `/tokens/${t1.id}/recall`, s.version)); // #1 back
    expect(tokenByNo(s, 1)).toMatchObject({ status: 'WAITING', recalledAt: expect.any(String) });
    expect(s.next.map((t) => t.tokenNo)).toEqual([1, 3, 4]);

    s = ok(await post(agent, `/queues/${queueDayId}/next`, s.version));
    expect(s.current?.tokenNo).toBe(1);
    expect(tokenByNo(s, 2).status).toBe('DONE');
  });

  // ── token actions ────────────────────────────────────────────────────────

  it('done on a DONE token is a 200 no-op, even with an old version', async () => {
    const { agent, queueDayId, snap } = await setup(2);
    let s = ok(await post(agent, `/queues/${queueDayId}/next`, snap.version));
    const t1 = tokenByNo(s, 1);
    s = ok(await post(agent, `/tokens/${t1.id}/done`, s.version));
    expect(tokenByNo(s, 1).status).toBe('DONE');
    const version = s.version;

    const again = ok(await post(agent, `/tokens/${t1.id}/done`, version - 1));
    expect(again.version).toBe(version);
    expect(await prisma.event.count({ where: { tokenId: t1.id, type: 'DONE' } })).toBe(1);
  });

  it('skip on a WAITING token → 409 INVALID_STATE', async () => {
    const { agent, snap } = await setup(2);
    const res = await post(agent, `/tokens/${tokenByNo(snap, 2).id}/skip`, snap.version);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INVALID_STATE');
  });

  it('recall on a token that was never skipped → 409 INVALID_STATE', async () => {
    const { agent, snap } = await setup(1);
    const res = await post(agent, `/tokens/${tokenByNo(snap, 1).id}/recall`, snap.version);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INVALID_STATE');
  });

  // ── pause / resume / close ───────────────────────────────────────────────

  it('pause → call-next 409 QUEUE_PAUSED; resume → call-next works', async () => {
    const { agent, queueDayId, snap } = await setup(2);
    let s = ok(await post(agent, `/queues/${queueDayId}/next`, snap.version));
    s = ok(await post(agent, `/queues/${queueDayId}/pause`, s.version));
    expect(s.status).toBe('PAUSED');
    expect(s.current?.tokenNo).toBe(1); // CALLED stays CALLED

    const res = await post(agent, `/queues/${queueDayId}/next`, s.version);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('QUEUE_PAUSED');

    // Pausing again is a no-op.
    expect(ok(await post(agent, `/queues/${queueDayId}/pause`, s.version)).version).toBe(s.version);

    s = ok(await post(agent, `/queues/${queueDayId}/resume`, s.version));
    expect(s.status).toBe('OPEN');
    s = ok(await post(agent, `/queues/${queueDayId}/next`, s.version));
    expect(s.current?.tokenNo).toBe(2);
  });

  it('close cleans up the day; tokens can no longer be issued', async () => {
    const { agent, doctor, queueDayId, snap } = await setup(3);
    let s = ok(await post(agent, `/queues/${queueDayId}/next`, snap.version));
    s = ok(await post(agent, `/queues/${queueDayId}/close`, s.version));

    expect(s.status).toBe('CLOSED');
    expect(s.tokens.map((t) => [t.tokenNo, t.status])).toEqual([
      [1, 'DONE'],
      [2, 'CANCELLED'],
      [3, 'CANCELLED'],
    ]);
    expect(s.undoable?.label).toBe('Close day');

    const res = await agent.post(`/doctors/${doctor.id}/tokens`).send({ patientName: 'Late One' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('QUEUE_CLOSED');
  });

  // ── undo ─────────────────────────────────────────────────────────────────

  it('undo after call-next restores the previous CALLED token and WAITING state', async () => {
    const { agent, queueDayId, snap } = await setup(3);
    let s = ok(await post(agent, `/queues/${queueDayId}/next`, snap.version)); // #1
    const before = s;
    s = ok(await post(agent, `/queues/${queueDayId}/next`, s.version)); // #1 done, #2 called
    expect(s.undoable).toMatchObject({ label: 'Call #2', expiresAt: expect.any(String) });

    s = ok(
      await post(agent, `/queues/${queueDayId}/undo`, s.version, { eventId: s.undoable!.eventId }),
    );
    expect(s.version).toBe(before.version + 2); // undo is a new version, not a rewind
    expect(s.current?.tokenNo).toBe(1);
    expect(s.tokens.map((t) => [t.tokenNo, t.status])).toEqual(
      before.tokens.map((t) => [t.tokenNo, t.status]),
    );
    expect(s.undoable).toBeNull(); // one level only

    const t2 = await prisma.token.findFirstOrThrow({ where: { queueDayId, tokenNo: 2 } });
    expect(t2).toMatchObject({ status: 'WAITING', calledAt: null, startedAt: null });
    const t1 = await prisma.token.findFirstOrThrow({ where: { queueDayId, tokenNo: 1 } });
    expect(t1).toMatchObject({ status: 'CALLED', doneAt: null });
    const q = await prisma.queueDay.findUniqueOrThrow({ where: { id: queueDayId } });
    expect(q.currentTokenNo).toBe(1);
    expect(await prisma.event.count({ where: { queueDayId, type: 'UNDONE' } })).toBe(3);
  });

  it('undo close reopens the queue and brings tokens back', async () => {
    const { agent, queueDayId, snap } = await setup(2);
    let s = ok(await post(agent, `/queues/${queueDayId}/next`, snap.version));
    const before = s;
    s = ok(await post(agent, `/queues/${queueDayId}/close`, s.version));
    s = ok(
      await post(agent, `/queues/${queueDayId}/undo`, s.version, { eventId: s.undoable!.eventId }),
    );
    expect(s.status).toBe('OPEN');
    expect(s.tokens.map((t) => [t.tokenNo, t.status])).toEqual(
      before.tokens.map((t) => [t.tokenNo, t.status]),
    );
    const cancelled = await prisma.token.count({ where: { cancelledAt: { not: null } } });
    expect(cancelled).toBe(0);
  });

  it('undo after 30 s → 409 UNDO_EXPIRED', async () => {
    const { agent, queueDayId, snap } = await setup(1);
    const s = ok(await post(agent, `/queues/${queueDayId}/next`, snap.version));
    const eventId = s.undoable!.eventId;
    await prisma.event.updateMany({
      where: { queueDayId, queueVersion: s.version },
      data: { at: new Date(Date.now() - 31_000) },
    });

    expect((await today(agent, s.doctorId)).undoable).toBeNull();
    const res = await post(agent, `/queues/${queueDayId}/undo`, s.version, { eventId });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('UNDO_EXPIRED');
  });

  it('cannot undo once something else happened', async () => {
    const { agent, doctor, queueDayId, snap } = await setup(2);
    const s = ok(await post(agent, `/queues/${queueDayId}/next`, snap.version));
    const eventId = s.undoable!.eventId;
    const after = await walkIn(agent, doctor.id, 'New Walkin'); // bumps the version
    expect(after.undoable).toBeNull();

    const res = await post(agent, `/queues/${queueDayId}/undo`, after.version, { eventId });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('UNDO_EXPIRED');
  });

  it('undo of an undo → 409 UNDO_EXPIRED', async () => {
    const { agent, queueDayId, snap } = await setup(1);
    let s = ok(await post(agent, `/queues/${queueDayId}/next`, snap.version));
    s = ok(
      await post(agent, `/queues/${queueDayId}/undo`, s.version, { eventId: s.undoable!.eventId }),
    );
    const undoEvent = await prisma.event.findFirstOrThrow({
      where: { queueDayId, type: 'UNDONE', queueVersion: s.version },
    });
    const res = await post(agent, `/queues/${queueDayId}/undo`, s.version, {
      eventId: undoEvent.id,
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('UNDO_EXPIRED');
  });

  // ── access ───────────────────────────────────────────────────────────────

  it('roles and clinic scope', async () => {
    const { clinic, doctor, queueDayId, snap } = await setup(2);
    const other = await createDoctor(clinic.id, 'Dr. Reddy', { alwaysOpen: true });
    const ownDoc = await loginAs(
      app,
      (await createStaff(clinic.id, 'DOCTOR', { doctorId: doctor.id })).email,
    );
    const otherDoc = await loginAs(
      app,
      (await createStaff(clinic.id, 'DOCTOR', { doctorId: other.id })).email,
    );
    const stranger = await loginAs(
      app,
      (await createStaff((await createClinic('Other')).id, 'OWNER')).email,
    );

    // A doctor may call their own queue but not pause it or touch a colleague's.
    expect((await post(otherDoc, `/queues/${queueDayId}/next`, snap.version)).status).toBe(403);
    expect((await post(ownDoc, `/queues/${queueDayId}/pause`, snap.version)).status).toBe(403);
    const s = ok(await post(ownDoc, `/queues/${queueDayId}/next`, snap.version));
    expect((await post(ownDoc, `/tokens/${tokenByNo(s, 1).id}/done`, s.version)).status).toBe(200);

    // Another clinic sees nothing.
    expect((await post(stranger, `/queues/${queueDayId}/next`, s.version)).status).toBe(404);
    expect((await post(stranger, `/tokens/${tokenByNo(s, 2).id}/skip`, s.version)).status).toBe(
      404,
    );
    expect((await stranger.get(`/doctors/${doctor.id}/today`)).status).toBe(404);
    const list = await stranger.get('/doctors');
    expect(list.body.doctors).toEqual([]);

    // No cookie.
    expect((await post(request.agent(app), `/queues/${queueDayId}/next`, 0)).status).toBe(401);
  });

  it('rejects a body without expectedVersion', async () => {
    const { agent, queueDayId } = await setup(1);
    const res = await agent.post(`/queues/${queueDayId}/next`).send({});
    expect(res.status).toBe(400);
  });
});
