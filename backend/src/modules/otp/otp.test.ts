import type { OtpSendResponse, OtpVerifyResponse, PublicClinicResponse } from '@clinicq/shared';
import request from 'supertest';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { describeDb, resetDb } from '../../../test/db';
import { createClinic, createDoctor, createStaff } from '../../../test/factories';
import { phone } from '../../../test/http';
import { createApp } from '../../app';
import { prisma } from '../../db/prisma';
import { signStaffToken } from '../../lib/jwt';
import { type Notifier, type SendResult, setNotifier } from '../../notifications/notifier';
import { otpDelivery } from './otp.service';

/** Captures every OTP message; `fail` makes the next sends fail. */
function spyNotifier() {
  const sent: { to: string; message: string }[] = [];
  let fail = false;
  const notifier: Notifier = {
    channel: 'console',
    send: vi.fn(async (to: string, message: string): Promise<SendResult> => {
      if (fail) return { ok: false, error: 'provider down' };
      sent.push({ to, message });
      return { ok: true };
    }),
  };
  return {
    notifier,
    sent,
    failNext: (v: boolean) => (fail = v),
    lastCode: () => /\b(\d{6})\b/.exec(sent.at(-1)?.message ?? '')?.[1] ?? '',
  };
}

describeDb('OTP (3.3, D-32)', () => {
  const app = createApp({ rateLimits: { enabled: false } });
  const otpApp = createApp({ rateLimits: { enabled: false }, requireOtp: true });
  let spy: ReturnType<typeof spyNotifier>;

  beforeEach(async () => {
    await resetDb();
    spy = spyNotifier();
    setNotifier(spy.notifier);
  });
  afterEach(() => setNotifier(null));
  afterAll(() => prisma.$disconnect());

  const send = (p: string, ip = '10.0.0.1', a = app) =>
    request(a).post('/public/otp/send').set('X-Forwarded-For', ip).send({ phone: p });
  const verify = (requestId: string, code: string, a = app) =>
    request(a).post('/public/otp/verify').send({ requestId, code });

  async function ticketFor(p: string, a = app) {
    const s = await send(p, '10.0.0.1', a);
    expect(s.status).toBe(202);
    const v = await verify((s.body as OtpSendResponse).requestId, spy.lastCode(), a);
    expect(v.status).toBe(200);
    return (v.body as OtpVerifyResponse).otpTicket;
  }

  describe('send', () => {
    it('sends a 6-digit code to the phone and stores only its hash', async () => {
      const res = await send(phone(1));

      expect(res.status).toBe(202);
      const body = res.body as OtpSendResponse;
      expect(body.expiresInSec).toBe(300);
      expect(body.resendAfterSec).toBe(30);
      expect(spy.sent).toHaveLength(1);
      expect(spy.sent[0]!.to).toBe(`+91${phone(1)}`);
      const code = spy.lastCode();
      expect(code).toMatch(/^\d{6}$/);

      const row = await prisma.otpRequest.findUniqueOrThrow({ where: { id: body.requestId } });
      expect(row.phone).toBe(`+91${phone(1)}`);
      expect(row.codeHash).toMatch(/^[0-9a-f]{64}$/);
      expect(row.codeHash).not.toContain(code);
      expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBe(5 * 60 * 1000);
      expect(JSON.stringify(res.body)).not.toContain(code);
    });

    it('allows 3 codes per phone per hour', async () => {
      for (let i = 0; i < 3; i++)
        expect((await send(phone(1), `10.0.0.${i + 1}`)).status).toBe(202);
      const res = await send(phone(1), '10.0.0.9');
      expect(res.status).toBe(429);
      expect(res.body.error.code).toBe('RATE_LIMITED');
      expect(spy.sent).toHaveLength(3);
    });

    it('allows 10 codes per IP per hour', async () => {
      for (let i = 1; i <= 10; i++) expect((await send(phone(i), '10.9.9.9')).status).toBe(202);
      const res = await send(phone(11), '10.9.9.9');
      expect(res.status).toBe(429);
      expect(res.body.error.code).toBe('RATE_LIMITED');
    });

    it('answers 503 when the code cannot be sent, without using up the hourly limit', async () => {
      spy.failNext(true);
      const res = await send(phone(1));
      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe('OTP_SEND_FAILED');
      expect(await prisma.otpRequest.count()).toBe(0);
    });

    it('rejects an invalid phone', async () => {
      const res = await send('12345');
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });
  });

  describe('verify', () => {
    it('returns a ticket for the right code, once', async () => {
      const s = await send(phone(1));
      const { requestId } = s.body as OtpSendResponse;

      const ok = await verify(requestId, spy.lastCode());
      expect(ok.status).toBe(200);
      expect((ok.body as OtpVerifyResponse).otpTicket).toBeTruthy();
      expect((ok.body as OtpVerifyResponse).expiresInSec).toBe(600);

      const again = await verify(requestId, spy.lastCode());
      expect(again.status).toBe(400);
      expect(again.body.error).toMatchObject({ code: 'OTP_INVALID', details: { reason: 'USED' } });
    });

    it('allows 5 attempts, then refuses even the right code', async () => {
      const s = await send(phone(1));
      const { requestId } = s.body as OtpSendResponse;
      const right = spy.lastCode();
      const wrong = right === '000000' ? '111111' : '000000';

      for (let left = 4; left >= 0; left--) {
        const res = await verify(requestId, wrong);
        expect(res.status).toBe(400);
        expect(res.body.error.details).toEqual({ reason: 'WRONG_CODE', attemptsLeft: left });
      }
      const res = await verify(requestId, right);
      expect(res.status).toBe(400);
      expect(res.body.error.details).toMatchObject({ reason: 'TOO_MANY_ATTEMPTS' });
    });

    it('refuses an expired code', async () => {
      const s = await send(phone(1));
      const { requestId } = s.body as OtpSendResponse;
      await prisma.otpRequest.update({
        where: { id: requestId },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      const res = await verify(requestId, spy.lastCode());
      expect(res.status).toBe(400);
      expect(res.body.error.details).toMatchObject({ reason: 'EXPIRED' });
    });

    it('refuses an unknown request', async () => {
      const res = await verify('00000000-0000-4000-8000-000000000000', '123456');
      expect(res.status).toBe(400);
      expect(res.body.error.details).toMatchObject({ reason: 'NOT_FOUND' });
    });
  });

  describe('taking a token with REQUIRE_OTP', () => {
    async function doctor() {
      const clinic = await createClinic();
      const d = await createDoctor(clinic.id, 'Dr. Rao', { alwaysOpen: true });
      return { clinic, doctor: d };
    }
    const take = (doctorId: string, body: object, a = otpApp) =>
      request(a).post(`/public/doctors/${doctorId}/tokens`).send(body);

    it('says on the clinic page whether a code is needed', async () => {
      const { clinic } = await doctor();
      const on = await request(otpApp).get(`/public/clinics/${clinic.slug}`);
      const off = await request(app).get(`/public/clinics/${clinic.slug}`);
      expect((on.body as PublicClinicResponse).otpRequired).toBe(true);
      expect((off.body as PublicClinicResponse).otpRequired).toBe(false);
      // Dev and tests print codes on the console, so "Find my token" stays on (D-41).
      expect((on.body as PublicClinicResponse).otpAvailable).toBe(true);
    });

    it('refuses a token without a ticket', async () => {
      const { doctor: d } = await doctor();
      const res = await take(d.id, { patientName: 'Asha', patientPhone: phone(1) });
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('OTP_REQUIRED');
      expect(await prisma.token.count()).toBe(0);
    });

    it('refuses a ticket for another phone, a forged ticket and a staff session', async () => {
      const { clinic, doctor: d } = await doctor();
      const other = await ticketFor(phone(2), otpApp);
      const staff = await createStaff(clinic.id, 'OWNER');
      const session = await signStaffToken({
        sub: staff.id,
        clinicId: clinic.id,
        role: 'OWNER',
        doctorId: null,
      });

      for (const otpTicket of [other, 'not-a-ticket', session]) {
        const res = await take(d.id, { patientName: 'Asha', patientPhone: phone(1), otpTicket });
        expect(res.status, otpTicket.slice(0, 12)).toBe(401);
        expect(res.body.error.code).toBe('OTP_INVALID');
      }
      expect(await prisma.token.count()).toBe(0);
    });

    it('issues a verified token, and the ticket works for a second name (D-32)', async () => {
      const { doctor: d } = await doctor();
      const otpTicket = await ticketFor(phone(1), otpApp);

      const first = await take(d.id, { patientName: 'Asha', patientPhone: phone(1), otpTicket });
      const second = await take(d.id, { patientName: 'Ravi', patientPhone: phone(1), otpTicket });

      expect(first.status).toBe(201);
      expect(second.status).toBe(201);
      const tokens = await prisma.token.findMany({ orderBy: { tokenNo: 'asc' } });
      expect(tokens.map((t) => t.phoneVerified)).toEqual([true, true]);
    });

    it('marks a token verified when a ticket is sent even if OTP is optional', async () => {
      const { doctor: d } = await doctor();
      const otpTicket = await ticketFor(phone(1));
      const res = await take(d.id, { patientName: 'Asha', patientPhone: phone(1), otpTicket }, app);
      expect(res.status).toBe(201);
      expect((await prisma.token.findFirstOrThrow()).phoneVerified).toBe(true);

      const plain = await take(d.id, { patientName: 'Ravi', patientPhone: phone(3) }, app);
      expect(plain.status).toBe(201);
    });
  });
});

describe('who delivers codes (D-41)', () => {
  const via = (channel: Notifier['channel']): Notifier => ({
    channel,
    send: async () => ({ ok: true }),
  });

  it('production sends codes only by SMS: never to Telegram or the server log', () => {
    expect(otpDelivery(via('telegram'), true)).toBeNull();
    expect(otpDelivery(via('console'), true)).toBeNull();
    const sms = via('msg91');
    expect(otpDelivery(sms, true)).toBe(sms);
  });

  it('dev prints codes on the console, Telegram included', () => {
    expect(otpDelivery(via('telegram'), false)?.channel).toBe('console');
    const consoleNotifier = via('console');
    expect(otpDelivery(consoleNotifier, false)).toBe(consoleNotifier);
  });
});
