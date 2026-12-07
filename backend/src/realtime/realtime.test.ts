import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type {
  ClientToServerEvents,
  JoinAck,
  JoinRequest,
  PublicQueueSnapshot,
  ServerToClientEvents,
  SocketTicketResponse,
  StaffQueueSnapshot,
} from '@clinicq/shared';
import { io as connect, type Socket } from 'socket.io-client';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { describeDb, resetDb } from '../../test/db';
import { createClinic, createDoctor, createStaff, TEST_PASSWORD } from '../../test/factories';
import { phone } from '../../test/http';
import { createApp } from '../app';
import { prisma } from '../db/prisma';
import { attachRealtime, type RealtimeServer } from './io';

type Client = Socket<ServerToClientEvents, ClientToServerEvents>;

describeDb('realtime', () => {
  const app = createApp({ rateLimits: { enabled: false } });
  let httpServer: HttpServer;
  let io: RealtimeServer;
  let url: string;
  const clients: Client[] = [];

  beforeAll(async () => {
    httpServer = createServer(app);
    io = attachRealtime(httpServer);
    await new Promise<void>((resolve) => httpServer.listen(0, resolve));
    url = `http://localhost:${(httpServer.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await io.close(); // also closes httpServer
    await prisma.$disconnect();
  });

  beforeEach(resetDb);
  afterEach(() => {
    for (const c of clients.splice(0)) c.disconnect();
  });

  /** Session cookie header for a staff member (`name=value`). */
  async function cookieFor(email: string) {
    const res = await request(app).post('/auth/login').send({ email, password: TEST_PASSWORD });
    expect(res.status).toBe(200);
    const setCookie = res.headers['set-cookie'] as unknown as string[];
    return setCookie[0]!.split(';')[0]!;
  }

  async function client(cookie?: string, auth?: { ticket: string }): Promise<Client> {
    const socket: Client = connect(url, {
      transports: ['websocket'],
      forceNew: true,
      extraHeaders: cookie ? { cookie } : undefined,
      auth,
    });
    clients.push(socket);
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('connect_error', reject);
    });
    return socket;
  }

  const join = (socket: Client, req: JoinRequest) =>
    new Promise<JoinAck>((resolve) => socket.emit('join', req, resolve));

  type Payload<E extends keyof ServerToClientEvents> = Parameters<ServerToClientEvents[E]>[0];

  /**
   * Resolves with the next `event` payload that passes `match`, or rejects after `ms`.
   * Broadcasts are fire-and-forget (D-20): one from an earlier request can still be in flight,
   * so tests match on the version or queue they expect instead of taking whatever comes first.
   */
  function next<E extends keyof ServerToClientEvents>(
    socket: Client,
    event: E,
    match: (payload: Payload<E>) => boolean = () => true,
    ms = 1000,
  ) {
    return new Promise<Payload<E>>((resolve, reject) => {
      // reason: socket.io-client's typed on/off can't narrow a generic event name
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const s = socket as any;
      const handler = (payload: Payload<E>) => {
        if (!match(payload)) return;
        clearTimeout(timer);
        s.off(event, handler);
        resolve(payload);
      };
      const timer = setTimeout(() => {
        s.off(event, handler);
        reject(new Error(`no ${event} within ${ms} ms`));
      }, ms);
      s.on(event, handler);
    });
  }

  /** Expects no matching `event` for `ms`. */
  async function silent<E extends keyof ServerToClientEvents>(
    socket: Client,
    event: E,
    match: (payload: Payload<E>) => boolean = () => true,
    ms = 300,
  ) {
    await expect(next(socket, event, match, ms)).rejects.toThrow(/no /);
  }

  async function setup() {
    const clinic = await createClinic('Sunrise Clinic');
    const doctor = await createDoctor(clinic.id, 'Dr. Rao', { alwaysOpen: true });
    const desk = await createStaff(clinic.id, 'RECEPTIONIST');
    const cookie = await cookieFor(desk.email);
    const staff = request.agent(app).set('Cookie', cookie);
    const todayRes = await staff.get(`/doctors/${doctor.id}/today`);
    expect(todayRes.status).toBe(200);
    const queueDayId = (todayRes.body as StaffQueueSnapshot).queueDayId;
    return { clinic, doctor, cookie, staff, queueDayId };
  }

  async function takeToken(doctorId: string, i: number) {
    const res = await request(app)
      .post(`/public/doctors/${doctorId}/tokens`)
      .send({ patientName: `Patient Secret ${i}`, patientPhone: phone(i) });
    expect(res.status).toBe(201);
  }

  it('heartbeat notices a silent drop within 15 s, not the default 45 s (D-22)', () => {
    expect(io.engine.opts).toMatchObject({ pingInterval: 10_000, pingTimeout: 5_000 });
  });

  it('call-next over REST reaches the public and staff rooms within 1 s; public has no names or phones', async () => {
    const { doctor, cookie, staff, queueDayId } = await setup();
    await takeToken(doctor.id, 1);
    await takeToken(doctor.id, 2);

    const patient = await client();
    const desk = await client(cookie);
    expect(await join(patient, { room: 'queue', queueDayId })).toEqual({ ok: true });
    expect(await join(desk, { room: 'staff', queueDayId })).toEqual({ ok: true });

    const version = (await staff.get(`/doctors/${doctor.id}/today`)).body.version as number;
    const publicUpdate = next(patient, 'queue:updated', (p) => p.version === version + 1);
    const staffUpdate = next(desk, 'queue:staff-updated', (p) => p.version === version + 1);
    const called = next(patient, 'token:called');

    const res = await staff.post(`/queues/${queueDayId}/next`).send({ expectedVersion: version });
    expect(res.status).toBe(200);

    const pub: PublicQueueSnapshot = await publicUpdate;
    expect(pub.version).toBe(version + 1);
    expect(pub.current).toEqual({ tokenNo: 1, isPriority: false });
    expect(pub.waitingCount).toBe(1);
    const raw = JSON.stringify(pub);
    expect(raw).not.toMatch(/Patient Secret|patientName|phone/i);
    expect(raw).not.toContain('9000000001');

    const st = await staffUpdate;
    expect(st.version).toBe(version + 1);
    expect(st.tokens.map((t) => t.patientName)).toContain('Patient Secret 1');

    expect(await called).toEqual({
      queueDayId,
      tokenNo: 1,
      isPriority: false,
      doctorName: 'Dr. Rao',
    });

    // Patients never get the staff payload.
    await silent(patient, 'queue:staff-updated');
  });

  it('issuing a token broadcasts the new waiting count', async () => {
    const { doctor, queueDayId } = await setup();
    const patient = await client();
    expect(await join(patient, { room: 'queue', queueDayId })).toEqual({ ok: true });

    const update = next(patient, 'queue:updated', (p) => p.waitingCount === 1);
    await takeToken(doctor.id, 1);
    expect((await update).queueDayId).toBe(queueDayId);
  });

  it('a patient cancel broadcasts to the public room', async () => {
    const { doctor, queueDayId } = await setup();
    await takeToken(doctor.id, 1);
    const tokenId = (await prisma.token.findFirstOrThrow()).id;
    const patient = await client();
    expect(await join(patient, { room: 'queue', queueDayId })).toEqual({ ok: true });

    const update = next(patient, 'queue:updated', (p) => p.waitingCount === 0);
    expect((await request(app).delete(`/public/tokens/${tokenId}`)).status).toBe(200);
    expect((await update).queueDayId).toBe(queueDayId);
  });

  it('a walk-in broadcasts to the staff room', async () => {
    const { doctor, cookie, staff, queueDayId } = await setup();
    const desk = await client(cookie);
    expect(await join(desk, { room: 'staff', queueDayId })).toEqual({ ok: true });

    const update = next(desk, 'queue:staff-updated');
    const res = await staff.post(`/doctors/${doctor.id}/tokens`).send({ patientName: 'Walk In' });
    expect(res.status).toBe(201);
    expect((await update).tokens.map((t) => t.patientName)).toEqual(['Walk In']);
  });

  it('the display room gets updates and token:called for its own clinic only', async () => {
    const { clinic, doctor, staff, queueDayId } = await setup();
    const other = await setup();
    const tv = await client();
    expect(await join(tv, { room: 'display', clinicSlug: clinic.slug })).toEqual({ ok: true });
    // Nothing from the other clinic may reach this TV, for the whole test.
    const leak = silent(tv, 'queue:updated', (p) => p.queueDayId === other.queueDayId, 2000);

    await takeToken(doctor.id, 1);
    await takeToken(other.doctor.id, 2);

    const version = (await staff.get(`/doctors/${doctor.id}/today`)).body.version as number;
    const update = next(
      tv,
      'queue:updated',
      (p) => p.queueDayId === queueDayId && p.version === version + 1,
    );
    const called = next(tv, 'token:called');
    expect(
      (await staff.post(`/queues/${queueDayId}/next`).send({ expectedVersion: version })).status,
    ).toBe(200);
    expect((await update).queueDayId).toBe(queueDayId);
    expect((await called).tokenNo).toBe(1);

    const otherVersion = (await other.staff.get(`/doctors/${other.doctor.id}/today`)).body
      .version as number;
    expect(
      (
        await other.staff
          .post(`/queues/${other.queueDayId}/next`)
          .send({ expectedVersion: otherVersion })
      ).status,
    ).toBe(200);
    await leak;
  });

  it('staff room needs a valid session for this clinic and doctor (D-19)', async () => {
    const { clinic, doctor, queueDayId } = await setup();
    const other = await setup();

    const anonymous = await client();
    expect(await join(anonymous, { room: 'staff', queueDayId })).toEqual({
      ok: false,
      error: 'UNAUTHORIZED',
    });

    const forged = await client('cq_session=not-a-jwt');
    expect(await join(forged, { room: 'staff', queueDayId })).toEqual({
      ok: false,
      error: 'UNAUTHORIZED',
    });

    const otherClinic = await client(other.cookie);
    expect(await join(otherClinic, { room: 'staff', queueDayId })).toEqual({
      ok: false,
      error: 'NOT_FOUND',
    });

    const colleague = await createDoctor(clinic.id, 'Dr. Reddy');
    const doctorStaff = await createStaff(clinic.id, 'DOCTOR', { doctorId: colleague.id });
    const doctorSocket = await client(await cookieFor(doctorStaff.email));
    expect(await join(doctorSocket, { room: 'staff', queueDayId })).toEqual({
      ok: false,
      error: 'FORBIDDEN',
    });

    // A refused socket gets nothing.
    const update = silent(otherClinic, 'queue:staff-updated');
    const staffForDoctor = await createStaff(clinic.id, 'RECEPTIONIST');
    await request
      .agent(app)
      .set('Cookie', await cookieFor(staffForDoctor.email))
      .post(`/doctors/${doctor.id}/tokens`)
      .send({ patientName: 'Walk In' });
    await update;
  });

  it('a socket ticket joins the staff room without a cookie (D-21)', async () => {
    const { cookie, staff, queueDayId } = await setup();
    const res = await staff.get('/auth/socket-ticket');
    expect(res.status).toBe(200);
    const body = res.body as SocketTicketResponse;
    expect(body.expiresInSec).toBe(60);

    const desk = await client(undefined, { ticket: body.ticket });
    expect(await join(desk, { room: 'staff', queueDayId })).toEqual({ ok: true });

    // Tickets and session tokens are not interchangeable.
    const sessionToken = cookie.split('=')[1]!;
    const withSession = await client(undefined, { ticket: sessionToken });
    expect(await join(withSession, { room: 'staff', queueDayId })).toEqual({
      ok: false,
      error: 'UNAUTHORIZED',
    });
    const me = await request(app).get('/auth/me').set('Cookie', `cq_session=${body.ticket}`);
    expect(me.status).toBe(401);
  });

  it('GET /auth/socket-ticket needs a session', async () => {
    expect((await request(app).get('/auth/socket-ticket')).status).toBe(401);
  });

  it('rejects unknown rooms and malformed joins', async () => {
    const socket = await client();
    expect(
      await join(socket, { room: 'queue', queueDayId: '00000000-0000-4000-8000-000000000000' }),
    ).toEqual({ ok: false, error: 'NOT_FOUND' });
    expect(await join(socket, { room: 'display', clinicSlug: 'no-such-clinic' })).toEqual({
      ok: false,
      error: 'NOT_FOUND',
    });
    expect(
      // reason: deliberately invalid payload
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await join(socket, { room: 'queue', queueDayId: 'nope' } as any),
    ).toEqual({ ok: false, error: 'BAD_REQUEST' });
    expect(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await join(socket, { room: 'everything' } as any),
    ).toEqual({ ok: false, error: 'BAD_REQUEST' });
  });

  it('leave stops updates', async () => {
    const { doctor, queueDayId } = await setup();
    const patient = await client();
    expect(await join(patient, { room: 'queue', queueDayId })).toEqual({ ok: true });
    patient.emit('leave', { room: 'queue', queueDayId });
    // Round-trip a join on another room so the leave has been processed.
    await join(patient, { room: 'display', clinicSlug: 'no-such-clinic' });

    const quiet = silent(patient, 'queue:updated');
    await takeToken(doctor.id, 1);
    await quiet;
  });
});
