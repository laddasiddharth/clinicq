import type { StaffQueueSnapshot } from '@clinicq/shared';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { describeDb, resetDb } from '../../test/db';
import { createClinic, createDoctor, createStaff } from '../../test/factories';
import { loginAs, phone } from '../../test/http';
import { createApp } from '../app';
import { prisma } from '../db/prisma';
import { type Notifier, setNotifier } from './notifier';
import { checkAlmostTurn } from './triggers';

/** Notifier spy: records every message, always succeeds. */
function spyNotifier() {
  const sent: { to: string; message: string }[] = [];
  const notifier: Notifier = {
    channel: 'console',
    send: vi.fn(async (to: string, message: string) => {
      sent.push({ to, message });
      return { ok: true };
    }),
  };
  return { notifier, sent };
}

/** Messages are sent after the response, in the background: give them time to land. */
const settle = () => new Promise((r) => setTimeout(r, 300));

describeDb('"almost your turn" trigger (3.2, D-31)', () => {
  const app = createApp({ rateLimits: { enabled: false } });
  let spy: ReturnType<typeof spyNotifier>;

  beforeEach(async () => {
    await resetDb();
    spy = spyNotifier();
    setNotifier(spy.notifier);
  });
  afterEach(() => setNotifier(null));
  afterAll(() => prisma.$disconnect());

  async function setup(n: number) {
    const clinic = await createClinic();
    const doctor = await createDoctor(clinic.id, 'Dr. Rao', { alwaysOpen: true });
    const desk = await createStaff(clinic.id, 'RECEPTIONIST');
    const agent = await loginAs(app, desk.email);
    for (let i = 1; i <= n; i++) {
      const res = await agent
        .post(`/doctors/${doctor.id}/tokens`)
        .send({ patientName: `Patient ${i}`, patientPhone: phone(i) });
      expect(res.status).toBe(201);
    }
    const snap = await today(agent, doctor.id);
    return { doctor, agent, snap };
  }

  async function today(agent: TestAgent, doctorId: string) {
    const res = await agent.get(`/doctors/${doctorId}/today`);
    expect(res.status).toBe(200);
    return res.body as StaffQueueSnapshot;
  }

  async function act(agent: TestAgent, path: string, version: number) {
    const res = await agent.post(path).send({ expectedVersion: version });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body as StaffQueueSnapshot;
  }

  const tokenByNo = (snap: StaffQueueSnapshot, no: number) =>
    snap.tokens.find((t) => t.tokenNo === no)!;
  const messagesFor = (tokenId: string) =>
    spy.sent.filter((m) => m.message.includes(`/t/${tokenId}`));

  it('notifies every token exactly once over 10 call-nexts', async () => {
    const { agent, snap: start } = await setup(12);
    let snap = start;
    for (let k = 1; k <= 10; k++) {
      snap = await act(agent, `/queues/${snap.queueDayId}/next`, snap.version);
      // After k calls, tokens up to k + 2 have ≤ 2 ahead; tokens 1–3 were marked at creation.
      // Waiting here mirrors a real clinic (minutes between calls): a token already CALLED by
      // the time its message goes out is skipped on purpose (D-30).
      const expected = Math.max(0, Math.min(k + 2, 12) - 3);
      await vi.waitFor(() => expect(spy.sent).toHaveLength(expected), { timeout: 3000 });
    }
    await settle();

    // Tokens 1–3 joined with ≤ 2 ahead: marked at creation, never messaged.
    for (const no of [1, 2, 3]) expect(messagesFor(tokenByNo(snap, no).id)).toHaveLength(0);
    for (let no = 4; no <= 12; no++) {
      const t = tokenByNo(snap, no);
      expect(messagesFor(t.id), `token ${no}`).toHaveLength(1);
      expect(messagesFor(t.id)[0]!.to).toBe(`+91${phone(no)}`);
    }
    expect(spy.sent).toHaveLength(9);

    const events = await prisma.event.findMany({
      where: { queueDayId: snap.queueDayId, type: 'NOTIFIED' },
    });
    expect(events).toHaveLength(9);
    expect(new Set(events.map((e) => e.tokenId)).size).toBe(9);
    // Never part of an action: Undo must not see it.
    expect(events.every((e) => e.queueVersion === null && e.actorStaffId === null)).toBe(true);
  });

  it('never messages a token that was cancelled', async () => {
    const { agent, snap: start } = await setup(6);
    const five = tokenByNo(start, 5);
    expect((await request(app).delete(`/public/tokens/${five.id}`)).status).toBe(200);

    let snap = await today(agent, start.doctorId);
    // One call at a time, as at a real desk (see the exactly-once test).
    for (let i = 0; i < 5; i++) {
      snap = await act(agent, `/queues/${snap.queueDayId}/next`, snap.version);
      await settle();
    }

    expect(messagesFor(five.id)).toHaveLength(0);
    expect(messagesFor(tokenByNo(snap, 4).id)).toHaveLength(1);
    expect(messagesFor(tokenByNo(snap, 6).id)).toHaveLength(1);
  });

  it('sends nothing to a patient who joins with 1 ahead, but marks them', async () => {
    const { snap } = await setup(2);
    await settle();

    expect(spy.sent).toHaveLength(0);
    const two = await prisma.token.findUniqueOrThrow({ where: { id: tokenByNo(snap, 2).id } });
    expect(two.notifiedAt).not.toBeNull();
    const notified = await prisma.event.count({ where: { type: 'NOTIFIED' } });
    expect(notified).toBe(0);
  });

  it('catches a jump from 3 ahead to 1 ahead (D-31: ≤ 2, not exactly 2)', async () => {
    const { snap } = await setup(4);
    // Token 4 has 3 ahead. Two patients ahead cancel before any trigger runs.
    await prisma.token.updateMany({
      where: { queueDayId: snap.queueDayId, tokenNo: { in: [1, 2] } },
      data: { status: 'CANCELLED', cancelledAt: new Date() },
    });
    const enqueued: string[] = [];
    await checkAlmostTurn(snap.queueDayId, { enqueue: (job) => enqueued.push(job.tokenId) });

    expect(enqueued).toEqual([tokenByNo(snap, 4).id]);
  });

  it('holds messages while the queue is paused and sends them on resume', async () => {
    const { agent, snap: start } = await setup(4);
    let snap = await act(agent, `/queues/${start.queueDayId}/pause`, start.version);
    // Token 1 leaves: token 4 now has 2 ahead, but the doctor is on a break.
    expect((await request(app).delete(`/public/tokens/${tokenByNo(snap, 1).id}`)).status).toBe(200);
    await settle();
    expect(spy.sent).toHaveLength(0);

    snap = await today(agent, start.doctorId);
    await act(agent, `/queues/${snap.queueDayId}/resume`, snap.version);
    await vi.waitFor(() => expect(spy.sent).toHaveLength(1), { timeout: 3000 });
    expect(messagesFor(tokenByNo(snap, 4).id)).toHaveLength(1);
  });
});
