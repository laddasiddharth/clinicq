import {
  type ClinicMeResponse,
  type RegisterClinicResponse,
  slugify,
  slugWithSuffix,
} from '@clinicq/shared';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { describeDb, resetDb } from '../../../test/db';
import { createApp } from '../../app';
import { prisma } from '../../db/prisma';

describe('slugify (D-35)', () => {
  it('makes a lowercase hyphenated slug', () => {
    expect(slugify('Sri Sai Clinic & Diagnostics')).toBe('sri-sai-clinic-diagnostics');
    expect(slugify('  Dr. Rao’s   Clinic!! ')).toBe('dr-rao-s-clinic');
    expect(slugify('Clínica Médica')).toBe('clinica-medica');
  });
  it('falls back when the name has no latin letters', () => {
    expect(slugify('శ్రీ క్లినిక్')).toBe('clinic');
    expect(slugify('AB')).toBe('ab-clinic');
  });
  it('caps length without a trailing hyphen', () => {
    const slug = slugify(`${'a'.repeat(49)} bcd`);
    expect(slug).toBe('a'.repeat(49));
    expect(slugWithSuffix('a'.repeat(50), 12)).toBe(`${'a'.repeat(47)}-12`);
  });
});

let n = 0;
function input(overrides: { clinic?: object; owner?: object } = {}) {
  n++;
  return {
    clinic: {
      name: 'Sunrise Clinic',
      address: '12 MG Road',
      phone: '040 2345 6789',
      ...overrides.clinic,
    },
    owner: {
      name: 'Asha Rao',
      email: `owner${n}@test.local`,
      password: 'long-enough-pw',
      ...overrides.owner,
    },
  };
}

describeDb('POST /clinics', () => {
  const app = createApp({ rateLimits: { enabled: false } });

  afterAll(async () => {
    await prisma.$disconnect();
  });
  beforeEach(resetDb);

  it('creates the clinic and its OWNER, and logs the owner in', async () => {
    const agent = request.agent(app);
    const res = await agent.post('/clinics').send(input({ owner: { email: ' Asha@Test.Local ' } }));
    expect(res.status).toBe(201);
    const { staff } = res.body as RegisterClinicResponse;
    expect(staff).toMatchObject({
      role: 'OWNER',
      email: 'asha@test.local',
      clinicName: 'Sunrise Clinic',
      clinicSlug: 'sunrise-clinic',
      doctorId: null,
    });

    const me = await agent.get('/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.staff.id).toBe(staff.id);

    const clinic = await prisma.clinic.findUniqueOrThrow({ where: { id: staff.clinicId } });
    expect(clinic).toMatchObject({
      address: '12 MG Road',
      phone: '040 2345 6789',
      timezone: 'Asia/Kolkata',
    });
    const row = await prisma.staff.findUniqueOrThrow({ where: { id: staff.id } });
    expect(row.passwordHash).not.toContain('long-enough-pw');

    // The new owner can log in with the password later.
    const login = await request(app)
      .post('/auth/login')
      .send({ email: 'asha@test.local', password: 'long-enough-pw' });
    expect(login.status).toBe(200);
  });

  it('leaves out blank optional fields', async () => {
    const res = await request(app)
      .post('/clinics')
      .send(input({ clinic: { slug: '', address: '  ', phone: '' } }));
    expect(res.status).toBe(201);
    const clinic = await prisma.clinic.findFirstOrThrow();
    expect(clinic).toMatchObject({ slug: 'sunrise-clinic', address: null, phone: null });
  });

  it('suffixes -2, -3 when the name-based slug is taken', async () => {
    const slugs: string[] = [];
    for (let i = 0; i < 3; i++) {
      const res = await request(app).post('/clinics').send(input());
      expect(res.status).toBe(201);
      slugs.push((res.body as RegisterClinicResponse).staff.clinicSlug);
    }
    expect(slugs).toEqual(['sunrise-clinic', 'sunrise-clinic-2', 'sunrise-clinic-3']);
  });

  it('gives concurrent signups with the same name distinct slugs', async () => {
    const results = await Promise.all(
      Array.from({ length: 4 }, () => request(app).post('/clinics').send(input())),
    );
    expect(results.map((r) => r.status)).toEqual([201, 201, 201, 201]);
    const slugs = results.map((r) => (r.body as RegisterClinicResponse).staff.clinicSlug).sort();
    expect(slugs).toEqual([
      'sunrise-clinic',
      'sunrise-clinic-2',
      'sunrise-clinic-3',
      'sunrise-clinic-4',
    ]);
  });

  it('uses a chosen slug, and refuses one that is taken', async () => {
    const first = await request(app)
      .post('/clinics')
      .send(input({ clinic: { slug: 'Rao-Kids' } }));
    expect(first.status).toBe(201);
    expect((first.body as RegisterClinicResponse).staff.clinicSlug).toBe('rao-kids');

    const second = await request(app)
      .post('/clinics')
      .send(input({ clinic: { slug: 'rao-kids' } }));
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('SLUG_TAKEN');
    expect(await prisma.clinic.count()).toBe(1);
    expect(await prisma.staff.count()).toBe(1);
  });

  it('refuses an email that already has an account, creating nothing', async () => {
    const first = await request(app)
      .post('/clinics')
      .send(input({ owner: { email: 'same@test.local' } }));
    expect(first.status).toBe(201);
    const second = await request(app)
      .post('/clinics')
      .send(input({ owner: { email: 'SAME@test.local' } }));
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('EMAIL_TAKEN');
    expect(second.headers['set-cookie']).toBeUndefined();
    expect(await prisma.clinic.count()).toBe(1);
  });

  it('validates the body', async () => {
    const cases = [
      input({ owner: { password: 'short' } }),
      input({ owner: { email: 'not-an-email' } }),
      input({ clinic: { name: ' ' } }),
      input({ clinic: { slug: 'Bad Slug!' } }),
      input({ clinic: { phone: 'call me' } }),
      { clinic: { name: 'No owner' } },
    ];
    for (const body of cases) {
      const res = await request(app).post('/clinics').send(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
    expect(await prisma.clinic.count()).toBe(0);
  });

  it('ignores a clinicId or role in the body', async () => {
    const res = await request(app)
      .post('/clinics')
      .send({ ...input(), clinicId: '00000000-0000-0000-0000-000000000000', role: 'DOCTOR' });
    expect(res.status).toBe(201);
    expect((res.body as RegisterClinicResponse).staff.role).toBe('OWNER');
  });

  it('is rate limited per IP', async () => {
    const limited = createApp();
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      statuses.push((await request(limited).post('/clinics').send(input())).status);
    }
    expect(statuses).toEqual([201, 201, 201, 201, 201, 429]);
  });
});

describeDb('GET /clinics/me', () => {
  const app = createApp({ rateLimits: { enabled: false } });
  beforeEach(resetDb);

  it('needs a login', async () => {
    expect((await request(app).get('/clinics/me')).status).toBe(401);
  });

  it('returns my clinic and onboarding progress', async () => {
    const agent = request.agent(app);
    const reg = await agent.post('/clinics').send(input());
    const { clinicId } = (reg.body as RegisterClinicResponse).staff;

    let me = (await agent.get('/clinics/me')).body as ClinicMeResponse;
    expect(me.clinic).toMatchObject({ id: clinicId, slug: 'sunrise-clinic' });
    expect(me.setup).toEqual({ doctors: 0, doctorsWithHours: 0 });

    await prisma.doctor.create({ data: { clinicId, name: 'Dr. A' } });
    await prisma.doctor.create({
      data: {
        clinicId,
        name: 'Dr. B',
        hours: { create: [{ weekday: 1, startTime: '09:00', endTime: '13:00' }] },
      },
    });
    await prisma.doctor.create({ data: { clinicId, name: 'Dr. Gone', isActive: false } });

    me = (await agent.get('/clinics/me')).body as ClinicMeResponse;
    expect(me.setup).toEqual({ doctors: 2, doctorsWithHours: 1 });
  });
});
