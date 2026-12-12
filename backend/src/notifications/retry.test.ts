import { beforeEach, expect, it, vi } from 'vitest';
import { describeDb, resetDb } from '../../test/db';
import { createClinic, createDoctor } from '../../test/factories';
import { prisma } from '../db/prisma';
import { env } from '../config/env';
import { logger } from '../lib/logger';
import type { Notifier, SendResult } from './notifier';
import { type NotifyJob, RETRY_DELAYS_MS, runNotifyJob } from './retry';

/** A notifier whose results are scripted per call; records what it was asked to send. */
function scripted(...results: (SendResult | Error)[]) {
  const sent: { to: string; message: string; kind?: string }[] = [];
  const notifier: Notifier = {
    channel: 'console',
    send: vi.fn(async (to: string, message: string, kind?: string) => {
      sent.push({ to, message, kind });
      const r = results.shift() ?? { ok: true };
      if (r instanceof Error) throw r;
      return r;
    }),
  };
  return { notifier, sent };
}

/** Collects scheduled retries instead of waiting real seconds. */
function scheduler() {
  const scheduled: { job: NotifyJob; delayMs: number }[] = [];
  return {
    scheduled,
    schedule: (job: NotifyJob, delayMs: number) => scheduled.push({ job, delayMs }),
  };
}

async function waitingToken(phone = '+919876543123') {
  const clinic = await createClinic();
  const doctor = await createDoctor(clinic.id, 'Dr. Rao');
  const day = await prisma.queueDay.create({
    data: { doctorId: doctor.id, date: new Date('2026-12-06T00:00:00Z'), lastTokenNo: 5 },
  });
  return prisma.token.create({
    data: {
      queueDayId: day.id,
      tokenNo: 5,
      patientName: 'Asha',
      patientPhone: phone,
      source: 'QR',
    },
  });
}

describeDb('runNotifyJob (D-30)', () => {
  beforeEach(resetDb);

  it('sends the almost-turn message with the token link to the patient phone', async () => {
    const token = await waitingToken();
    const { notifier, sent } = scripted({ ok: true, providerId: 'p1' });
    const s = scheduler();

    const out = await runNotifyJob(
      { type: 'ALMOST_TURN', tokenId: token.id, attempt: 0 },
      {
        notifier,
        schedule: s.schedule,
      },
    );

    expect(out).toBe('SENT');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe('+919876543123');
    expect(sent[0]!.kind).toBe('ALMOST_TURN');
    expect(sent[0]!.message).toContain(`${env.WEB_URL}/t/${token.id}`);
    expect(sent[0]!.message).toContain('Dr. Rao');
    expect(s.scheduled).toHaveLength(0);
  });

  // The public demo's patients have made-up but real-looking numbers and anyone can run its
  // queue: no SMS may ever go to them (D-52). Telegram is opt-in by the visitor, so it still works.
  it('never texts patients of the demo clinic', async () => {
    const token = await waitingToken();
    const day = await prisma.queueDay.findUniqueOrThrow({
      where: { id: token.queueDayId },
      select: { doctor: { select: { clinicId: true } } },
    });
    await prisma.clinic.update({ where: { id: day.doctor.clinicId }, data: { isDemo: true } });
    const { notifier, sent } = scripted();

    const out = await runNotifyJob(
      { type: 'ALMOST_TURN', tokenId: token.id, attempt: 0 },
      { notifier },
    );

    expect(out).toBe('SKIPPED');
    expect(sent).toHaveLength(0);
  });

  it('still sends Telegram alerts the demo visitor linked', async () => {
    const token = await waitingToken();
    const day = await prisma.queueDay.findUniqueOrThrow({
      where: { id: token.queueDayId },
      select: { doctor: { select: { clinicId: true } } },
    });
    await prisma.clinic.update({ where: { id: day.doctor.clinicId }, data: { isDemo: true } });
    await prisma.token.update({
      where: { id: token.id },
      data: { notifyChannel: 'TELEGRAM', notifyAddress: '12345' },
    });
    const { notifier, sent } = scripted();
    const telegram: Notifier = { ...notifier, channel: 'telegram' };

    const out = await runNotifyJob(
      { type: 'ALMOST_TURN', tokenId: token.id, attempt: 0 },
      { notifier: telegram },
    );

    expect(out).toBe('SENT');
    expect(sent[0]!.to).toBe('12345');
  });

  it('retries after 1 s, 5 s and 30 s, then logs NOTIFY_FAILED', async () => {
    const token = await waitingToken();
    const fail = { ok: false, error: 'provider down' };
    const { notifier, sent } = scripted(fail, new Error('boom'), fail, fail);
    const s = scheduler();
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);

    let job: NotifyJob = { type: 'ALMOST_TURN', tokenId: token.id, attempt: 0 };
    const outcomes: string[] = [];
    for (let i = 0; i < 4; i++) {
      outcomes.push(await runNotifyJob(job, { notifier, schedule: s.schedule }));
      if (s.scheduled[i]) job = s.scheduled[i]!.job;
    }

    expect(outcomes).toEqual(['RETRY', 'RETRY', 'RETRY', 'FAILED']);
    expect(sent).toHaveLength(4);
    expect(s.scheduled.map((x) => x.delayMs)).toEqual([...RETRY_DELAYS_MS]);
    expect(s.scheduled.map((x) => x.job.attempt)).toEqual([1, 2, 3]);
    expect(JSON.stringify(error.mock.calls)).toContain('NOTIFY_FAILED');
    error.mockRestore();
  });

  it('stops retrying once the patient has cancelled', async () => {
    const token = await waitingToken();
    const { notifier, sent } = scripted({ ok: false, error: 'down' });
    const s = scheduler();

    await runNotifyJob(
      { type: 'ALMOST_TURN', tokenId: token.id, attempt: 0 },
      {
        notifier,
        schedule: s.schedule,
      },
    );
    await prisma.token.update({
      where: { id: token.id },
      data: { status: 'CANCELLED', cancelledAt: new Date() },
    });
    const out = await runNotifyJob(s.scheduled[0]!.job, { notifier, schedule: s.schedule });

    expect(out).toBe('SKIPPED');
    expect(sent).toHaveLength(1);
    expect(s.scheduled).toHaveLength(1);
  });

  it('skips tokens without a phone (walk-ins) and unknown tokens', async () => {
    const token = await waitingToken('');
    const { notifier, sent } = scripted();
    const s = scheduler();

    expect(
      await runNotifyJob(
        { type: 'ALMOST_TURN', tokenId: token.id, attempt: 0 },
        {
          notifier,
          schedule: s.schedule,
        },
      ),
    ).toBe('SKIPPED');
    expect(
      await runNotifyJob(
        { type: 'ALMOST_TURN', tokenId: '00000000-0000-4000-8000-000000000000', attempt: 0 },
        { notifier, schedule: s.schedule },
      ),
    ).toBe('SKIPPED');
    expect(sent).toHaveLength(0);
  });
});
