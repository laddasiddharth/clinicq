import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { signStaffToken, type StaffClaims } from '../lib/jwt';
import { requireAuth, requireRole } from './auth';
import { errorHandler } from './error';

// A tiny app so the middleware is tested without the database.
const app = express();
app.use((req, _res, next) => {
  // minimal cookie parsing for this test app
  const match = /cq_session=([^;]+)/.exec(req.headers.cookie ?? '');
  req.cookies = match ? { cq_session: match[1] } : {};
  next();
});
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

const claims = (role: StaffClaims['role']): StaffClaims => ({
  sub: `staff-${role}`,
  clinicId: 'clinic-1',
  role,
  doctorId: role === 'DOCTOR' ? 'doctor-1' : null,
});

async function as(role: StaffClaims['role']) {
  return `cq_session=${await signStaffToken(claims(role))}`;
}

describe('requireAuth', () => {
  it('sets req.staff from a valid token', async () => {
    const res = await request(app)
      .get('/any')
      .set('Cookie', await as('DOCTOR'));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      id: 'staff-DOCTOR',
      clinicId: 'clinic-1',
      role: 'DOCTOR',
      doctorId: 'doctor-1',
    });
  });

  it('401 without a token', async () => {
    const res = await request(app).get('/any');
    expect(res.status).toBe(401);
  });
});

describe('requireRole', () => {
  it.each([
    ['OWNER', '/owner-only', 200],
    ['RECEPTIONIST', '/owner-only', 403],
    ['DOCTOR', '/owner-only', 403],
    ['OWNER', '/front-desk', 200],
    ['RECEPTIONIST', '/front-desk', 200],
    ['DOCTOR', '/front-desk', 403],
  ] as const)('%s → %s = %i', async (role, path, status) => {
    const res = await request(app)
      .get(path)
      .set('Cookie', await as(role));
    expect(res.status).toBe(status);
    if (status === 403) expect(res.body.error.code).toBe('FORBIDDEN');
  });
});
