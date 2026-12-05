import type { FindTokensResponse } from '@clinicq/shared';
import request from 'supertest';
import { afterAll, beforeEach, expect, it } from 'vitest';
import { describeDb, resetDb } from '../../../test/db';
import { createClinic, createDoctor, createStaff } from '../../../test/factories';
import { phone } from '../../../test/http';
import { createApp } from '../../app';
import { prisma } from '../../db/prisma';
import { signOtpTicket, signStaffToken } from '../../lib/jwt';
import { clinicToday } from '../../lib/time';

describeDb('find my token (3.4, D-33)', () => {
  // OTP optional for taking tokens: finding them still needs a verified phone.
  const app = createApp({ rateLimits: { enabled: false }, requireOtp: false });

  beforeEach(resetDb);
  afterAll(() => prisma.$disconnect());

  const me = `+91${phone(1)}`;
  const find = (slug: string, otpTicket?: string) =>
    request(app).post(`/public/clinics/${slug}/find-tokens`).send({ otpTicket });

  async function take(doctorId: string, name: string, p = phone(1)) {
    const res = await request(app)
      .post(`/public/doctors/${doctorId}/tokens`)
      .send({ patientName: name, patientPhone: p });
    expect(res.status).toBe(201);
    return res.body.token.id as string;
  }

  it("lists only this phone's active tokens today, in this clinic", async () => {
    const clinic = await createClinic('Sunrise');
    const rao = await createDoctor(clinic.id, 'Dr. Rao', { alwaysOpen: true });
    const reddy = await createDoctor(clinic.id, 'Dr. Reddy', { alwaysOpen: true });
    const elsewhere = await createClinic('Elsewhere');
    const other = await createDoctor(elsewhere.id, 'Dr. Other', { alwaysOpen: true });

    const asha = await take(rao.id, 'Asha');
    const ravi = await take(reddy.id, 'Ravi');
    const done = await take(rao.id, 'Meena');
    await prisma.token.update({ where: { id: done }, data: { status: 'DONE' } });
    const cancelled = await take(reddy.id, 'Kiran');
    await request(app).delete(`/public/tokens/${cancelled}`);
    await take(rao.id, 'Stranger', phone(2));
    await take(other.id, 'Asha');

    // Yesterday's token for the same phone.
    const yesterday = new Date(clinicToday(clinic.timezone).getTime() - 24 * 60 * 60 * 1000);
    const oldDay = await prisma.queueDay.create({
      data: { doctorId: rao.id, date: yesterday, lastTokenNo: 1 },
    });
    await prisma.token.create({
      data: {
        queueDayId: oldDay.id,
        tokenNo: 1,
        patientName: 'Asha',
        patientPhone: me,
        source: 'QR',
      },
    });

    const res = await find(clinic.slug, await signOtpTicket(me));

    expect(res.status).toBe(200);
    const { tokens } = res.body as FindTokensResponse;
    expect(tokens.map((t) => t.id).sort()).toEqual([asha, ravi].sort());
    expect(tokens.map((t) => t.doctor.name).sort()).toEqual(['Dr. Rao', 'Dr. Reddy']);
    expect(tokens.every((t) => t.status === 'WAITING')).toBe(true);
  });

  it('includes called and skipped tokens (still active)', async () => {
    const clinic = await createClinic();
    const rao = await createDoctor(clinic.id, 'Dr. Rao', { alwaysOpen: true });
    const a = await take(rao.id, 'Asha');
    const b = await take(rao.id, 'Ravi');
    await prisma.token.update({ where: { id: a }, data: { status: 'CALLED' } });
    await prisma.token.update({ where: { id: b }, data: { status: 'SKIPPED' } });

    const res = await find(clinic.slug, await signOtpTicket(me));
    expect((res.body as FindTokensResponse).tokens.map((t) => t.status).sort()).toEqual([
      'CALLED',
      'SKIPPED',
    ]);
  });

  it('returns an empty list when the phone has no tokens today', async () => {
    const clinic = await createClinic();
    const res = await find(clinic.slug, await signOtpTicket(me));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ tokens: [] });
  });

  it('always needs a valid OTP ticket, even when OTP is optional for taking tokens', async () => {
    const clinic = await createClinic();
    const staff = await createStaff(clinic.id, 'OWNER');
    const session = await signStaffToken({
      sub: staff.id,
      clinicId: clinic.id,
      role: 'OWNER',
      doctorId: null,
    });

    const missing = await find(clinic.slug);
    expect(missing.status).toBe(400);

    for (const ticket of ['forged', session]) {
      const res = await find(clinic.slug, ticket);
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('OTP_INVALID');
    }
  });

  it('404s an unknown clinic', async () => {
    const res = await find('no-such-clinic', await signOtpTicket(me));
    expect(res.status).toBe(404);
  });
});
