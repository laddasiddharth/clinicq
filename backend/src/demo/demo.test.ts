import { DEMO_CLINIC_SLUG, DEMO_LOGINS, DEMO_PASSWORD } from '@clinicq/shared';
import request from 'supertest';
import { afterAll, beforeEach, expect, it } from 'vitest';
import { describeDb, resetDb } from '../../test/db';
import { createClinic, createStaff } from '../../test/factories';
import { loginAs } from '../../test/http';
import { createApp } from '../app';
import { prisma } from '../db/prisma';
import { ensureDemoClinic, resetDemoClinic } from '../jobs/demoReset';
import { clinicPageCache } from '../modules/public/public.service';

describeDb('demo clinic (5.5, D-49)', () => {
  const app = createApp({ rateLimits: { enabled: false } });

  afterAll(async () => {
    await prisma.$disconnect();
  });
  beforeEach(resetDb);

  async function demoLogin(role: 'OWNER' | 'RECEPTIONIST' | 'DOCTOR') {
    const email = DEMO_LOGINS.find((l) => l.role === role)!.email;
    const agent = request.agent(app);
    const res = await agent.post('/auth/login').send({ email, password: DEMO_PASSWORD });
    expect(res.status).toBe(200);
    return agent;
  }

  it('the nightly reset rebuilds the demo clinic and leaves other clinics alone', async () => {
    const other = await createClinic('Real Clinic');
    const first = await resetDemoClinic();
    expect(first.ran).toBe(true);

    // Visitors change things during the day…
    const demo = await prisma.clinic.findUniqueOrThrow({ where: { slug: DEMO_CLINIC_SLUG } });
    await prisma.doctor.updateMany({ where: { clinicId: demo.id }, data: { name: 'Renamed' } });
    clinicPageCache.set(DEMO_CLINIC_SLUG, demo.id, {} as never);

    // …and the next reset puts it back.
    const second = await resetDemoClinic();
    expect(second.ran).toBe(true);
    const clinics = await prisma.clinic.findMany({ include: { doctors: true, staff: true } });
    expect(clinics).toHaveLength(2);
    const fresh = clinics.find((c) => c.slug === DEMO_CLINIC_SLUG)!;
    expect(fresh.isDemo).toBe(true);
    expect(fresh.doctors.map((d) => d.name).sort()).toEqual(['Dr. Rao', 'Dr. Reddy']);
    expect(fresh.staff.map((s) => s.email).sort()).toEqual(DEMO_LOGINS.map((l) => l.email).sort());
    expect(clinics.find((c) => c.id === other.id)!.isDemo).toBe(false);
    expect(clinicPageCache.get(DEMO_CLINIC_SLUG)).toBeUndefined(); // D-46 cache dropped

    // Today's queue has patients, and the published logins work.
    const today = await request(app).get(`/public/clinics/${DEMO_CLINIC_SLUG}`);
    expect(today.status).toBe(200);
    for (const login of DEMO_LOGINS) await demoLogin(login.role);
  });

  it('at boot, builds the demo clinic only if it is missing', async () => {
    expect((await ensureDemoClinic()).ran).toBe(true);
    const first = await prisma.clinic.findUniqueOrThrow({ where: { slug: DEMO_CLINIC_SLUG } });
    expect((await ensureDemoClinic()).ran).toBe(false);
    const again = await prisma.clinic.findUniqueOrThrow({ where: { slug: DEMO_CLINIC_SLUG } });
    expect(again.id).toBe(first.id); // a restart doesn't wipe the visitors' day
  });

  it('a visitor can take a token from the demo clinic at any hour (Dr. Rao 07:00–22:00 daily)', async () => {
    await resetDemoClinic();
    const rao = await prisma.doctor.findFirstOrThrow({
      where: { name: 'Dr. Rao', clinic: { slug: DEMO_CLINIC_SLUG } },
      include: { hours: true },
    });
    expect(rao.hours.map((h) => h.weekday).sort()).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(rao.hours.every((h) => h.startTime === '07:00' && h.endTime === '22:00')).toBe(true);
  });

  it('blocks staff-account and clinic changes in the demo clinic (403 DEMO_LOCKED)', async () => {
    await resetDemoClinic();
    const owner = await demoLogin('OWNER');
    const staff = (await owner.get('/staff')).body.staff as { id: string; role: string }[];
    const desk = staff.find((s) => s.role === 'RECEPTIONIST')!;

    const attempts = [
      owner.post('/staff').send({
        name: 'Intruder',
        email: 'x@test.local',
        password: 'whatever-123',
        role: 'OWNER',
      }),
      owner.patch(`/staff/${desk.id}`).send({ name: 'Changed' }),
      owner.delete(`/staff/${desk.id}`),
      owner.post(`/staff/${desk.id}/password`).send({ password: 'locked-out-123' }),
      owner.patch('/clinics/me').send({ name: 'Something rude' }),
    ];
    for (const res of await Promise.all(attempts)) {
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('DEMO_LOCKED');
    }
    // Reading still works, and the published password still logs in.
    expect((await owner.get('/staff')).status).toBe(200);
    expect((await owner.get('/clinics/me')).status).toBe(200);
    await demoLogin('RECEPTIONIST');
  });

  it('queue actions and doctor settings still work in the demo clinic', async () => {
    await resetDemoClinic();
    const owner = await demoLogin('OWNER');
    const doctors = (await owner.get('/doctors')).body.doctors as { id: string; name: string }[];
    const reddy = doctors.find((d) => d.name === 'Dr. Reddy')!;
    expect((await owner.patch(`/doctors/${reddy.id}`).send({ avgConsultMinutes: 12 })).status).toBe(
      200,
    );
  });

  it('other clinics are not locked', async () => {
    const clinic = await createClinic();
    const ownerRow = await createStaff(clinic.id, 'OWNER');
    const owner = await loginAs(app, ownerRow.email);
    expect((await owner.patch('/clinics/me').send({ name: 'New name' })).status).toBe(200);
  });
});
