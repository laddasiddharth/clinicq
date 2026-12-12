import request from 'supertest';
import { afterAll, beforeEach, expect, it } from 'vitest';
import { describeDb, resetDb } from '../../../test/db';
import { createClinic, createDoctor, createStaff, TEST_PASSWORD } from '../../../test/factories';
import { createApp } from '../../app';
import { prisma } from '../../db/prisma';

const COOKIE = 'cq_session';

function sessionCookie(res: request.Response): string | undefined {
  const raw = res.headers['set-cookie'] as unknown as string[] | undefined;
  return raw?.find((c) => c.startsWith(`${COOKIE}=`));
}

describeDb('auth', () => {
  let app: ReturnType<typeof createApp>;

  beforeEach(async () => {
    await resetDb();
    app = createApp(); // fresh rate-limiter state per test
  });
  afterAll(() => prisma.$disconnect());

  async function setup() {
    const clinic = await createClinic('Sunrise Clinic');
    const doctor = await createDoctor(clinic.id);
    const reception = await createStaff(clinic.id, 'RECEPTIONIST', {
      email: 'reception@test.local',
    });
    const doctorStaff = await createStaff(clinic.id, 'DOCTOR', {
      email: 'doc@test.local',
      doctorId: doctor.id,
    });
    return { clinic, doctor, reception, doctorStaff };
  }

  it('logs in, sets an httpOnly session cookie and returns the profile', async () => {
    const { clinic, reception } = await setup();
    const res = await request(app)
      .post('/auth/login')
      .send({ email: '  Reception@TEST.local ', password: TEST_PASSWORD });

    expect(res.status).toBe(200);
    expect(res.body.staff).toEqual({
      id: reception.id,
      name: reception.name,
      email: 'reception@test.local',
      role: 'RECEPTIONIST',
      clinicId: clinic.id,
      clinicName: 'Sunrise Clinic',
      clinicSlug: clinic.slug,
      doctorId: null,
    });
    expect(JSON.stringify(res.body)).not.toContain('passwordHash');

    const cookie = sessionCookie(res);
    expect(cookie).toBeDefined();
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).toMatch(/Path=\//);
  });

  it('wrong password and unknown email give the same 401', async () => {
    await setup();
    const wrongPw = await request(app)
      .post('/auth/login')
      .send({ email: 'reception@test.local', password: 'nope' });
    const unknown = await request(app)
      .post('/auth/login')
      .send({ email: 'ghost@test.local', password: TEST_PASSWORD });

    for (const res of [wrongPw, unknown]) {
      expect(res.status).toBe(401);
      expect(res.body.error).toMatchObject({
        code: 'UNAUTHORIZED',
        message: 'Wrong email or password',
      });
      expect(sessionCookie(res)).toBeUndefined();
    }
  });

  it('deactivated staff cannot log in', async () => {
    const clinic = await createClinic();
    await createStaff(clinic.id, 'RECEPTIONIST', { email: 'old@test.local', isActive: false });
    const res = await request(app)
      .post('/auth/login')
      .send({ email: 'old@test.local', password: TEST_PASSWORD });
    expect(res.status).toBe(401);
  });

  it('rejects invalid input with 400', async () => {
    const res = await request(app).post('/auth/login').send({ email: 'not-an-email' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('GET /auth/me works with the cookie and returns doctorId for doctors', async () => {
    const { doctor } = await setup();
    const agent = request.agent(app);
    await agent
      .post('/auth/login')
      .send({ email: 'doc@test.local', password: TEST_PASSWORD })
      .expect(200);

    const me = await agent.get('/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.staff).toMatchObject({ role: 'DOCTOR', doctorId: doctor.id });
  });

  it('GET /auth/me without a cookie or with a tampered one is 401', async () => {
    expect((await request(app).get('/auth/me')).status).toBe(401);
    const res = await request(app).get('/auth/me').set('Cookie', `${COOKIE}=abc.def.ghi`);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  it('GET /auth/me is 401 once the account is deactivated, even with a valid cookie', async () => {
    const { reception } = await setup();
    const agent = request.agent(app);
    await agent
      .post('/auth/login')
      .send({ email: 'reception@test.local', password: TEST_PASSWORD })
      .expect(200);
    await prisma.staff.update({ where: { id: reception.id }, data: { isActive: false } });
    expect((await agent.get('/auth/me')).status).toBe(401);
  });

  it('logout clears the cookie', async () => {
    await setup();
    const agent = request.agent(app);
    await agent
      .post('/auth/login')
      .send({ email: 'reception@test.local', password: TEST_PASSWORD })
      .expect(200);

    const out = await agent.post('/auth/logout');
    expect(out.status).toBe(204);
    expect(sessionCookie(out)).toMatch(/Expires=Thu, 01 Jan 1970/);
    expect((await agent.get('/auth/me')).status).toBe(401);
  });

  it('rate-limits login to 10 attempts per 15 minutes per IP', async () => {
    await setup();
    for (let i = 0; i < 10; i++) {
      await request(app)
        .post('/auth/login')
        .send({ email: 'reception@test.local', password: 'wrong' })
        .expect(401);
    }
    const res = await request(app)
      .post('/auth/login')
      .send({ email: 'reception@test.local', password: TEST_PASSWORD });
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
  });

  // A clinic's staff share one Wi-Fi IP (and demo visitors a carrier NAT): normal logins must not
  // lock everyone out; only wrong passwords count (D-51).
  it('does not count successful logins toward the limit', async () => {
    await setup();
    for (let i = 0; i < 12; i++) {
      await request(app)
        .post('/auth/login')
        .send({ email: 'reception@test.local', password: TEST_PASSWORD })
        .expect(200);
    }
    for (let i = 0; i < 9; i++) {
      await request(app)
        .post('/auth/login')
        .send({ email: 'reception@test.local', password: 'wrong' })
        .expect(401);
    }
    await request(app)
      .post('/auth/login')
      .send({ email: 'doc@test.local', password: TEST_PASSWORD })
      .expect(200);
  });
});
