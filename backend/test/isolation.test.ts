/**
 * Tenant isolation proof (Phase 4.3, rule 5 in docs/ARCHITECTURE.md).
 *
 * Clinic B's staff call every staff route with clinic A's ids. The route list comes from the
 * Express router itself (test/routes.ts), so a new staff route is covered the moment it exists;
 * a route with an id param this file can't fill fails the test instead of being skipped.
 *
 * For each route and each of B's roles:
 * - A's id must get exactly the response a random, nonexistent id gets — no oracle for whether
 *   an id exists in another clinic (404, never 403; a role check that fires first is fine
 *   because it fires for both). B's OWNER passes every role check, so must see 404.
 * - Routes without ids must not return anything of A's.
 * - Afterwards A's queue is unchanged.
 * Socket: A's staff cannot join B's staff room, and can't tell it from a nonexistent one.
 */
import { randomUUID } from 'node:crypto';
import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type {
  ClientToServerEvents,
  JoinAck,
  ServerToClientEvents,
  StaffQueueSnapshot,
  StaffRole,
  WalkInResponse,
} from '@clinicq/shared';
import { io as connect, type Socket } from 'socket.io-client';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { prisma } from '../src/db/prisma';
import { attachRealtime, type RealtimeServer } from '../src/realtime/io';
import { describeDb, resetDb } from './db';
import { createClinic, createDoctor, createStaff, TEST_PASSWORD } from './factories';
import { loginAs } from './http';
import { listRoutes } from './routes';

type Kind = 'doctor' | 'queueDay' | 'token' | 'staff';
type Ids = Record<Kind, string>;

/** Which entity an id param names: by param name, else (`:id`) by the path segment before it. */
const KIND_BY_PARAM: Record<string, Kind> = {
  doctorId: 'doctor',
  queueDayId: 'queueDay',
  tokenId: 'token',
  staffId: 'staff',
};
const KIND_BY_SEGMENT: Record<string, Kind> = {
  doctors: 'doctor',
  queues: 'queueDay',
  tokens: 'token',
  staff: 'staff',
};

function fillPath(path: string, ids: Ids): string {
  const segments = path.split('/');
  return segments
    .map((seg, i) => {
      if (!seg.startsWith(':')) return seg;
      const name = seg.slice(1);
      const kind =
        KIND_BY_PARAM[name] ?? (name === 'id' ? KIND_BY_SEGMENT[segments[i - 1] ?? ''] : undefined);
      if (!kind) {
        throw new Error(
          `isolation.test: don't know which entity "${seg}" in ${path} names — ` +
            'add it to KIND_BY_PARAM / KIND_BY_SEGMENT and seed one in clinic A',
        );
      }
      return ids[kind];
    })
    .join('/');
}

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

describeDb('tenant isolation', () => {
  const app = createApp({ rateLimits: { enabled: false } });
  const routes = listRoutes(app);
  const staffRoutes = routes.filter((r) => r.staff);

  let httpServer: HttpServer;
  let io: RealtimeServer;
  let url: string;
  const sockets: Socket<ServerToClientEvents, ClientToServerEvents>[] = [];

  beforeAll(async () => {
    httpServer = createServer(app);
    io = attachRealtime(httpServer);
    await new Promise<void>((resolve) => httpServer.listen(0, resolve));
    url = `http://localhost:${(httpServer.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await io.close();
    await prisma.$disconnect();
  });
  beforeEach(resetDb);
  afterEach(() => {
    for (const s of sockets.splice(0)) s.disconnect();
  });

  /** Clinic with a doctor, today's queue and one walk-in, run by its OWNER. */
  async function seedClinic(label: string) {
    const clinic = await createClinic(`Clinic ${label}`);
    const doctor = await createDoctor(clinic.id, `Dr. Secret${label}`, { alwaysOpen: true });
    const owner = await createStaff(clinic.id, 'OWNER');
    const receptionist = await createStaff(clinic.id, 'RECEPTIONIST');
    const doctorStaff = await createStaff(clinic.id, 'DOCTOR', { doctorId: doctor.id });
    const agent = await loginAs(app, owner.email);

    const today = await agent.get(`/doctors/${doctor.id}/today`);
    expect(today.status).toBe(200);
    const walkIn = await agent
      .post(`/doctors/${doctor.id}/tokens`)
      .send({ patientName: `Patient Secret${label}` });
    expect(walkIn.status).toBe(201);
    const token = (walkIn.body as WalkInResponse).token;
    const event = await prisma.event.findFirstOrThrow({ where: { tokenId: token.id } });

    return {
      clinic,
      doctor,
      staff: { OWNER: owner, RECEPTIONIST: receptionist, DOCTOR: doctorStaff },
      ids: {
        doctor: doctor.id,
        queueDay: (today.body as StaffQueueSnapshot).queueDayId,
        token: token.id,
        staff: receptionist.id,
      } satisfies Ids,
      eventId: event.id,
      secrets: [clinic.id, clinic.slug, doctor.id, doctor.name, token.id, `Patient Secret${label}`],
    };
  }

  /** Everything of A's a staff route could change: queue, tokens, doctors, hours, staff, clinic. */
  async function clinicState(a: { clinic: { id: string }; ids: Ids }) {
    return {
      queue: await queueState(a.ids.queueDay),
      clinic: await prisma.clinic.findUniqueOrThrow({ where: { id: a.clinic.id } }),
      doctors: await prisma.doctor.findMany({
        where: { clinicId: a.clinic.id },
        include: { hours: true },
        orderBy: { id: 'asc' },
      }),
      staff: await prisma.staff.findMany({
        where: { clinicId: a.clinic.id },
        orderBy: { id: 'asc' },
      }),
    };
  }

  async function queueState(queueDayId: string) {
    return prisma.queueDay.findUniqueOrThrow({
      where: { id: queueDayId },
      select: {
        version: true,
        status: true,
        tokens: { select: { id: true, status: true }, orderBy: { tokenNo: 'asc' } },
        _count: { select: { events: true } },
      },
    });
  }

  it('finds the known staff routes (route walker still works)', () => {
    const keys = staffRoutes.map((r) => `${r.method.toUpperCase()} ${r.path}`);
    expect(keys).toEqual(
      expect.arrayContaining([
        'GET /doctors',
        'GET /doctors/:id/today',
        'POST /doctors/:id/tokens',
        'POST /queues/:queueDayId/next',
        'POST /queues/:queueDayId/undo',
        'POST /tokens/:id/done',
        'GET /auth/me',
        'GET /clinics/me',
        'GET /clinics/me/reports',
        'POST /doctors/:id/absent',
        'POST /staff/:id/password',
      ]),
    );
    // Public routes must not be mistaken for staff ones, and vice versa.
    expect(keys).not.toContain('POST /auth/login');
    expect(keys).not.toContain('POST /clinics');
    expect(keys.some((k) => k.startsWith('GET /public/'))).toBe(false);
  });

  it("B's staff get nothing of A's on any staff route", async () => {
    const a = await seedClinic('A');
    const b = await seedClinic('B');
    const before = await clinicState(a);
    const missing: Ids = {
      doctor: randomUUID(),
      queueDay: randomUUID(),
      token: randomUUID(),
      staff: randomUUID(),
    };

    const roles: StaffRole[] = ['OWNER', 'RECEPTIONIST', 'DOCTOR'];
    for (const role of roles) {
      const agent = await loginAs(app, b.staff[role].email);

      for (const route of staffRoutes) {
        const label = `${role} ${route.method.toUpperCase()} ${route.path}`;
        const send = async (ag: TestAgent, path: string, body: object) => {
          const req = ag[route.method as Method](path);
          return route.method === 'get' ? req : req.send(body);
        };
        // Plausible bodies so a route can't fail validation before its clinic check.
        // Valid for every route, and pointing at A's rows wherever a body can name one
        // (e.g. B's owner adding a DOCTOR account linked to A's doctor).
        const bodyFor = (ids: Ids, eventId: string) => ({
          expectedVersion: before.queue.version,
          eventId,
          patientName: 'Intruder Patient',
          name: 'Intruder',
          email: `intruder-${randomUUID()}@test.local`,
          password: 'intruder-password',
          role: 'DOCTOR',
          doctorId: ids.doctor,
          hours: [{ weekday: 1, startTime: '09:00', endTime: '10:00' }],
          ...ids,
        });

        if (!route.path.includes(':')) {
          const res = await send(agent, route.path, bodyFor(a.ids, a.eventId));
          const text = JSON.stringify(res.body);
          for (const secret of a.secrets) {
            expect(text, `${label} leaked "${secret}"`).not.toContain(secret);
          }
          continue;
        }

        const withA = await send(agent, fillPath(route.path, a.ids), bodyFor(a.ids, a.eventId));
        const withMissing = await send(
          agent,
          fillPath(route.path, missing),
          bodyFor(missing, randomUUID()),
        );
        expect(withA.status, label).toBe(withMissing.status);
        expect(withA.body, label).toEqual(withMissing.body);
        expect([403, 404], label).toContain(withA.status);
        if (role === 'OWNER') expect(withA.status, label).toBe(404);
      }
    }

    expect(await clinicState(a)).toEqual(before);
  });

  it("A's staff socket cannot join B's staff room", async () => {
    const a = await seedClinic('A');
    const b = await seedClinic('B');

    async function staffSocket(email: string) {
      const login = await request(app).post('/auth/login').send({ email, password: TEST_PASSWORD });
      expect(login.status).toBe(200);
      const cookie = (login.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
      const socket: Socket<ServerToClientEvents, ClientToServerEvents> = connect(url, {
        transports: ['websocket'],
        forceNew: true,
        extraHeaders: { cookie },
      });
      sockets.push(socket);
      await new Promise<void>((resolve, reject) => {
        socket.once('connect', resolve);
        socket.once('connect_error', reject);
      });
      return socket;
    }
    const joinStaff = (s: Socket<ServerToClientEvents, ClientToServerEvents>, queueDayId: string) =>
      new Promise<JoinAck>((resolve) => s.emit('join', { room: 'staff', queueDayId }, resolve));

    for (const role of ['OWNER', 'RECEPTIONIST', 'DOCTOR'] as const) {
      const socket = await staffSocket(a.staff[role].email);
      expect(await joinStaff(socket, a.ids.queueDay), `${role} own room`).toEqual({ ok: true });
      const other = await joinStaff(socket, b.ids.queueDay);
      expect(other, role).toEqual({ ok: false, error: 'NOT_FOUND' });
      expect(other).toEqual(await joinStaff(socket, randomUUID()));
    }
  });
});
