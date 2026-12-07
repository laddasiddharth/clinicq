import type { ClinicMeResponse, StaffListResponse, StaffMember } from '@clinicq/shared';
import request from 'supertest';
import { afterAll, beforeEach, expect, it } from 'vitest';
import { describeDb, resetDb } from '../../../test/db';
import { createClinic, createDoctor, createStaff, TEST_PASSWORD } from '../../../test/factories';
import { loginAs } from '../../../test/http';
import { createApp } from '../../app';
import { prisma } from '../../db/prisma';

describeDb('staff admin (4.2, D-36)', () => {
  const app = createApp({ rateLimits: { enabled: false } });

  afterAll(async () => {
    await prisma.$disconnect();
  });
  beforeEach(resetDb);

  async function setup() {
    const clinic = await createClinic();
    const doctor = await createDoctor(clinic.id, 'Dr. Rao');
    const ownerRow = await createStaff(clinic.id, 'OWNER');
    return { clinic, doctor, ownerRow, owner: await loginAs(app, ownerRow.email) };
  }

  const newStaff = (overrides: object = {}) => ({
    name: 'Priya',
    email: 'Priya@Test.Local',
    password: 'desk-password',
    role: 'RECEPTIONIST',
    ...overrides,
  });

  it('owner adds a receptionist who can then log in', async () => {
    const { owner } = await setup();
    const res = await owner.post('/staff').send(newStaff());
    expect(res.status).toBe(201);
    expect(res.body.member as StaffMember).toMatchObject({
      name: 'Priya',
      email: 'priya@test.local',
      role: 'RECEPTIONIST',
      doctorId: null,
      isActive: true,
    });
    const login = await request(app)
      .post('/auth/login')
      .send({ email: 'priya@test.local', password: 'desk-password' });
    expect(login.status).toBe(200);

    const list = (await owner.get('/staff')).body as StaffListResponse;
    expect(list.staff.map((s) => s.role).sort()).toEqual(['OWNER', 'RECEPTIONIST']);
    expect(JSON.stringify(list)).not.toContain('passwordHash');
  });

  it('a DOCTOR account links to one doctor of this clinic', async () => {
    const { owner, doctor } = await setup();

    const missing = await owner.post('/staff').send(newStaff({ role: 'DOCTOR' }));
    expect(missing.status).toBe(400);

    const linked = await owner
      .post('/staff')
      .send(newStaff({ role: 'DOCTOR', doctorId: doctor.id }));
    expect(linked.status).toBe(201);
    expect(linked.body.member).toMatchObject({ doctorId: doctor.id, doctorName: 'Dr. Rao' });

    const second = await owner
      .post('/staff')
      .send(newStaff({ role: 'DOCTOR', doctorId: doctor.id, email: 'two@test.local' }));
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('DOCTOR_LINKED');

    // A doctor of another clinic looks like no doctor at all.
    const other = await createDoctor((await createClinic()).id, 'Dr. Elsewhere');
    const foreign = await owner
      .post('/staff')
      .send(newStaff({ role: 'DOCTOR', doctorId: other.id, email: 'three@test.local' }));
    expect(foreign.status).toBe(404);

    // Receptionists never keep a doctor link.
    const desk = await owner
      .post('/staff')
      .send(newStaff({ doctorId: doctor.id, email: 'desk@test.local' }));
    expect(desk.body.member.doctorId).toBeNull();
  });

  it('refuses an email that already has an account', async () => {
    const { owner, ownerRow } = await setup();
    const res = await owner.post('/staff').send(newStaff({ email: ownerRow.email }));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('EMAIL_TAKEN');
  });

  it('changing role and deactivating take effect on open sessions at once', async () => {
    const { owner, doctor } = await setup();
    const member = (await owner.post('/staff').send(newStaff())).body.member as StaffMember;
    const priya = request.agent(app);
    await priya.post('/auth/login').send({ email: 'priya@test.local', password: 'desk-password' });
    expect((await priya.post(`/doctors/${doctor.id}/absent`)).status).toBe(200);

    const asDoctor = await owner
      .patch(`/staff/${member.id}`)
      .send({ role: 'DOCTOR', doctorId: doctor.id });
    expect(asDoctor.status).toBe(200);
    expect(asDoctor.body.member).toMatchObject({ role: 'DOCTOR', doctorId: doctor.id });
    expect((await priya.post(`/doctors/${doctor.id}/absent`)).status).toBe(403);

    const back = await owner.patch(`/staff/${member.id}`).send({ role: 'RECEPTIONIST' });
    expect(back.body.member.doctorId).toBeNull();

    const off = await owner.delete(`/staff/${member.id}`);
    expect(off.body.member.isActive).toBe(false);
    expect((await priya.get('/auth/me')).status).toBe(401);
    const login = await request(app)
      .post('/auth/login')
      .send({ email: 'priya@test.local', password: 'desk-password' });
    expect(login.status).toBe(401);
  });

  it('password reset logs out older sessions; the new password works', async () => {
    const { owner } = await setup();
    const member = (await owner.post('/staff').send(newStaff())).body.member as StaffMember;
    const priya = request.agent(app);
    await priya.post('/auth/login').send({ email: 'priya@test.local', password: 'desk-password' });
    expect((await priya.get('/auth/me')).status).toBe(200);

    expect(
      (await owner.post(`/staff/${member.id}/password`).send({ password: 'short' })).status,
    ).toBe(400);
    const reset = await owner
      .post(`/staff/${member.id}/password`)
      .send({ password: 'brand-new-pw' });
    expect(reset.status).toBe(204);

    expect((await priya.get('/auth/me')).status).toBe(401);
    const old = await request(app)
      .post('/auth/login')
      .send({ email: 'priya@test.local', password: 'desk-password' });
    expect(old.status).toBe(401);
    const fresh = await request(app)
      .post('/auth/login')
      .send({ email: 'priya@test.local', password: 'brand-new-pw' });
    expect(fresh.status).toBe(200);
  });

  it("the owner can't demote, deactivate or reset themself", async () => {
    const { owner, ownerRow } = await setup();
    const results = await Promise.all([
      owner.patch(`/staff/${ownerRow.id}`).send({ role: 'RECEPTIONIST' }),
      owner.patch(`/staff/${ownerRow.id}`).send({ isActive: false }),
      owner.delete(`/staff/${ownerRow.id}`),
      owner.post(`/staff/${ownerRow.id}/password`).send({ password: 'another-password' }),
    ]);
    expect(results.map((r) => r.status)).toEqual([403, 403, 403, 403]);
    // Renaming yourself is fine.
    const renamed = await owner.patch(`/staff/${ownerRow.id}`).send({ name: 'Dr. Owner' });
    expect(renamed.status).toBe(200);
    expect((await owner.get('/auth/me')).status).toBe(200);
  });

  it('only the owner manages staff', async () => {
    const { clinic, ownerRow } = await setup();
    const deskRow = await createStaff(clinic.id, 'RECEPTIONIST');
    const desk = await loginAs(app, deskRow.email);
    const results = await Promise.all([
      desk.get('/staff'),
      desk.post('/staff').send(newStaff()),
      desk.patch(`/staff/${ownerRow.id}`).send({ isActive: false }),
      desk.post(`/staff/${ownerRow.id}/password`).send({ password: TEST_PASSWORD }),
    ]);
    expect(results.map((r) => r.status)).toEqual([403, 403, 403, 403]);
  });
});

describeDb('clinic settings (4.2, D-36)', () => {
  const app = createApp({ rateLimits: { enabled: false } });
  beforeEach(resetDb);

  it('owner edits name, address, phone and timezone; slug stays', async () => {
    const clinic = await createClinic('Old Name');
    const ownerRow = await createStaff(clinic.id, 'OWNER');
    const owner = await loginAs(app, ownerRow.email);

    const res = await owner.patch('/clinics/me').send({
      name: 'New Name',
      address: '1 Main Rd',
      phone: '+91 40 1234 5678',
      timezone: 'Asia/Dubai',
      slug: 'hijacked',
    });
    expect(res.status).toBe(200);
    expect((res.body as ClinicMeResponse).clinic).toMatchObject({
      name: 'New Name',
      slug: clinic.slug,
      address: '1 Main Rd',
      phone: '+91 40 1234 5678',
      timezone: 'Asia/Dubai',
    });

    const cleared = await owner.patch('/clinics/me').send({ address: '', phone: '' });
    expect(cleared.body.clinic).toMatchObject({ name: 'New Name', address: null, phone: null });
  });

  it('rejects bad values and non-owners', async () => {
    const clinic = await createClinic();
    const owner = await loginAs(app, (await createStaff(clinic.id, 'OWNER')).email);
    const desk = await loginAs(app, (await createStaff(clinic.id, 'RECEPTIONIST')).email);
    for (const body of [
      { timezone: 'Mars/Olympus' },
      { timezone: 'EST5EDT-ish' },
      { name: '' },
      { phone: 'x' },
    ]) {
      const res = await owner.patch('/clinics/me').send(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    expect((await desk.patch('/clinics/me').send({ name: 'Mine now' })).status).toBe(403);
  });
});
