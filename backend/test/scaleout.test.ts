/**
 * Scale-out (4.6, D-39): two backend instances share socket rooms and rate limits through
 * Redis. Needs REDIS_URL_TEST (a Redis of its own: keys are flushed) and DATABASE_URL_TEST.
 */
import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type {
  ClientToServerEvents,
  JoinAck,
  PublicQueueSnapshot,
  ServerToClientEvents,
  StaffQueueSnapshot,
} from '@clinicq/shared';
import { io as connect, type Socket } from 'socket.io-client';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { prisma } from '../src/db/prisma';
import { closeRedis, createRedis, type Redis } from '../src/lib/redis';
import { rateLimitPrefix } from '../src/middleware/rateLimit';
import { attachRealtime, getRealtime } from '../src/realtime/io';
import { hasTestDb, resetDb } from './db';
import { createClinic, createDoctor, createStaff } from './factories';
import { loginAs, phone } from './http';

const redisUrl = process.env.REDIS_URL_TEST ?? '';
const describeRedis = redisUrl ? describe : describe.skip;

type Client = Socket<ServerToClientEvents, ClientToServerEvents>;

describeRedis('scale-out with Redis (4.6, D-39)', () => {
  let redis: Redis;

  beforeAll(async () => {
    redis = createRedis(redisUrl, 'test');
    await redis.flushDb();
  });
  afterAll(async () => {
    await closeRedis(redis);
    await prisma.$disconnect();
  });

  describe('rate limits', () => {
    beforeEach(async () => {
      await redis.flushDb();
    });

    // Bad bodies fail validation (400) after the limiter has counted them: no DB needed.
    const login = (app: ReturnType<typeof createApp>) =>
      request(app).post('/auth/login').send({ email: 'nope' });

    it('two instances share one count per IP', async () => {
      const a = createApp({ rateLimits: { redis } });
      const b = createApp({ rateLimits: { redis } });
      for (let i = 0; i < 6; i++) expect((await login(a)).status).toBe(400);
      for (let i = 0; i < 4; i++) expect((await login(b)).status).toBe(400);
      // Login allows 10 per 15 min: the 11th is refused on either instance.
      const res = await login(a);
      expect(res.status).toBe(429);
      expect(res.body.error.code).toBe('RATE_LIMITED');
      expect((await login(b)).status).toBe(429);

      const keys = await redis.keys(`${rateLimitPrefix('login')}*`);
      expect(keys).toHaveLength(1);
      // Other limiters count separately.
      expect(await redis.keys(`${rateLimitPrefix('register')}*`)).toHaveLength(0);
    });

    it('without Redis each instance counts alone (the old behaviour)', async () => {
      const a = createApp({ rateLimits: { redis: null } });
      const b = createApp({ rateLimits: { redis: null } });
      for (let i = 0; i < 10; i++) await login(a);
      expect((await login(a)).status).toBe(429);
      expect((await login(b)).status).toBe(400);
    });

    it('a dead Redis lets requests through instead of failing them', async () => {
      const dead = createRedis('redis://127.0.0.1:1', 'dead', { failFast: true });
      try {
        const app = createApp({ rateLimits: { redis: dead } });
        const started = Date.now();
        for (let i = 0; i < 12; i++) expect((await login(app)).status).toBe(400);
        expect(Date.now() - started).toBeLessThan(5000);
      } finally {
        dead.destroy();
      }
    });
  });

  (hasTestDb ? describe : describe.skip)('socket rooms', () => {
    const app = createApp({ rateLimits: { enabled: false } });
    const servers: { http: HttpServer; io: ReturnType<typeof attachRealtime>; url: string }[] = [];

    beforeAll(async () => {
      // B first, then A: A is the instance `broadcast.ts` emits on in this process.
      for (let i = 0; i < 2; i++) {
        const http = createServer(app);
        const io = attachRealtime(http, { redisUrl });
        await io.redisAdapter!.ready;
        await new Promise<void>((r) => http.listen(0, r));
        servers.push({ http, io, url: `http://localhost:${(http.address() as AddressInfo).port}` });
      }
      expect(getRealtime()).toBe(servers[1]!.io);
    });
    afterAll(async () => {
      for (const s of servers) {
        await s.io.close();
        await s.io.redisAdapter?.close();
      }
    });
    beforeEach(resetDb);

    async function client(url: string): Promise<Client> {
      const socket: Client = connect(url, { transports: ['websocket'], forceNew: true });
      await new Promise<void>((resolve, reject) => {
        socket.once('connect', resolve);
        socket.once('connect_error', reject);
      });
      return socket;
    }

    it('a change made on one instance reaches patients connected to the other', async () => {
      const clinic = await createClinic();
      const doctor = await createDoctor(clinic.id, 'Dr. Rao', { alwaysOpen: true });
      const desk = await loginAs(app, (await createStaff(clinic.id, 'RECEPTIONIST')).email);
      const today = (await desk.get(`/doctors/${doctor.id}/today`)).body as StaffQueueSnapshot;

      const onB = await client(servers[0]!.url);
      const onA = await client(servers[1]!.url);
      try {
        for (const s of [onA, onB]) {
          const ack = await new Promise<JoinAck>((r) =>
            s.emit('join', { room: 'queue', queueDayId: today.queueDayId }, r),
          );
          expect(ack).toEqual({ ok: true });
        }
        const updated = (s: Client) =>
          new Promise<PublicQueueSnapshot>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('no queue:updated within 2 s')), 2000);
            s.on('queue:updated', (p) => {
              if (p.waitingCount !== 1) return;
              clearTimeout(timer);
              resolve(p);
            });
          });
        const gotA = updated(onA);
        const gotB = updated(onB);

        const res = await request(app)
          .post(`/public/doctors/${doctor.id}/tokens`)
          .send({ patientName: 'Patient Secret', patientPhone: phone(1) });
        expect(res.status).toBe(201);

        const [a, b] = await Promise.all([gotA, gotB]);
        expect(b).toEqual(a);
        expect(JSON.stringify(b)).not.toContain('Patient Secret');
      } finally {
        onA.disconnect();
        onB.disconnect();
      }
    });
  });
});
