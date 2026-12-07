import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { describeDb } from '../test/db';
import { createApp } from './app';

const app = createApp();

describe('app', () => {
  it('GET /health', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });

  it('GET /health/db → 200 when the database answers', async () => {
    const res = await request(createApp({ dbPing: async () => {} })).get('/health/db');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, db: 'up' });
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('GET /health/db → 503 DB_UNAVAILABLE when the ping fails', async () => {
    const res = await request(
      createApp({
        dbPing: async () => {
          throw new Error('connect ECONNREFUSED');
        },
      }),
    ).get('/health/db');
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('DB_UNAVAILABLE');
    expect(res.body.error.message).not.toContain('ECONNREFUSED');
  });

  it('GET /health/db → 503 when the ping hangs past the timeout', async () => {
    const res = await request(
      createApp({ dbPing: () => new Promise(() => {}), dbPingTimeoutMs: 50 }),
    ).get('/health/db');
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('DB_UNAVAILABLE');
  });

  it('unknown route → 404 in the standard error shape', async () => {
    const res = await request(app).get('/nope');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });

  it('malformed JSON → 400 VALIDATION_ERROR', async () => {
    const res = await request(app)
      .post('/health')
      .set('Content-Type', 'application/json')
      .send('{bad json');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });
});

describeDb('app with the test database', () => {
  it('GET /health/db pings the real database', async () => {
    const res = await request(createApp()).get('/health/db');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, db: 'up' });
  });
});
