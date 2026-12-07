import cookieParser from 'cookie-parser';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeEach, expect, it } from 'vitest';
import { describeDb, resetDb } from '../../test/db';
import { createClinic, createDoctor, createStaff } from '../../test/factories';
import { prisma } from '../db/prisma';
import { signStaffToken } from '../lib/jwt';
import { passwordVersion } from '../lib/password';
import { requireAuth, requireRole } from './auth';
import { errorHandler } from './error';

// A tiny app so the middleware is tested on its own (it reads the staff row, D-36).
const app = express();
app.use(cookieParser());
app.get('/any', requireAuth, (req, res) => {
  res.json(req.staff);
});
app.get('/owner-only', requireAuth, requireRole('OWNER'), (_req, res) => {
  res.json({ ok: true });
});
app.get('/front-desk', requireAuth, requireRole('OWNER', 'RECEPTIONIST'), (_req, res) => {
  res.json({ ok: true });
});
app.use(errorHandler);

type Role = 'OWNER' | 'RECEPTIONIST' | 'DOCTOR';

async function staffWithSession(role: Role) {
  const clinic = await createClinic();
  const doctor = role === 'DOCTOR' ? await createDoctor(clinic.id) : null;
  const staff = await createStaff(clinic.id, role, { doctorId: doctor?.id });
  const cookie = async (overrides: { role?: Role; clinicId?: string; pwv?: string } = {}) =>
    `cq_session=${await signStaffToken({
      sub: staff.id,
      clinicId: overrides.clinicId ?? clinic.id,
      role: overrides.role ?? role,
      doctorId: doctor?.id ?? null,
      pwv: overrides.pwv ?? passwordVersion(staff.passwordHash),
    })}`;
  return { clinic, doctor, staff, cookie };
}

describeDb('requireAuth', () => {
  beforeEach(resetDb);
  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('sets req.staff from the session and the staff row', async () => {
    const { clinic, doctor, staff, cookie } = await staffWithSession('DOCTOR');
    const res = await request(app)
      .get('/any')
      .set('Cookie', await cookie());
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      id: staff.id,
      clinicId: clinic.id,
      role: 'DOCTOR',
      doctorId: doctor!.id,
    });
  });

  it('401 without a token', async () => {
    const res = await request(app).get('/any');
    expect(res.status).toBe(401);
  });

  it('takes role and clinic from the database, not the token', async () => {
    const { clinic, cookie } = await staffWithSession('RECEPTIONIST');
    const res = await request(app)
      .get('/owner-only')
      .set('Cookie', await cookie({ role: 'OWNER', clinicId: 'another-clinic' }));
    expect(res.status).toBe(403);
    const any = await request(app)
      .get('/any')
      .set('Cookie', await cookie({ clinicId: 'another-clinic' }));
    expect(any.body.clinicId).toBe(clinic.id);
  });

  it('401 once the account is deactivated or deleted', async () => {
    const { staff, cookie } = await staffWithSession('OWNER');
    const session = await cookie();
    await prisma.staff.update({ where: { id: staff.id }, data: { isActive: false } });
    expect((await request(app).get('/any').set('Cookie', session)).status).toBe(401);
    await prisma.staff.delete({ where: { id: staff.id } });
    expect((await request(app).get('/any').set('Cookie', session)).status).toBe(401);
  });

  it('401 for a session from before a password change, or without a fingerprint', async () => {
    const { staff, cookie } = await staffWithSession('OWNER');
    const session = await cookie();
    await prisma.staff.update({ where: { id: staff.id }, data: { passwordHash: 'new-hash' } });
    expect((await request(app).get('/any').set('Cookie', session)).status).toBe(401);
    expect(
      (
        await request(app)
          .get('/any')
          .set('Cookie', await cookie({ pwv: passwordVersion('new-hash') }))
      ).status,
    ).toBe(200);
    const noPwv = `cq_session=${await signStaffToken({
      sub: staff.id,
      clinicId: staff.clinicId,
      role: 'OWNER',
      doctorId: null,
    })}`;
    expect((await request(app).get('/any').set('Cookie', noPwv)).status).toBe(401);
  });
});

describeDb('requireRole', () => {
  beforeEach(resetDb);

  it.each([
    ['OWNER', '/owner-only', 200],
    ['RECEPTIONIST', '/owner-only', 403],
    ['DOCTOR', '/owner-only', 403],
    ['OWNER', '/front-desk', 200],
    ['RECEPTIONIST', '/front-desk', 200],
    ['DOCTOR', '/front-desk', 403],
  ] as const)('%s → %s = %i', async (role, path, status) => {
    const { cookie } = await staffWithSession(role);
    const res = await request(app)
      .get(path)
      .set('Cookie', await cookie());
    expect(res.status).toBe(status);
    if (status === 403) expect(res.body.error.code).toBe('FORBIDDEN');
  });
});
