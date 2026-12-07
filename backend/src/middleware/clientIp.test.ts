import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { describeDb, resetDb } from '../../test/db';
import { createApp } from '../app';
import { CLIENT_IP_HEADER, PROXY_SECRET_HEADER, trustedClientIp } from './clientIp';

const SECRET = 'proxy-secret-proxy-secret-proxy-secret';

function appWith(secret: string | undefined) {
  const app = express();
  app.set('trust proxy', 1);
  app.use(trustedClientIp(secret));
  app.get('/ip', (req, res) => {
    res.json({
      ip: req.ip,
      sawSecret: PROXY_SECRET_HEADER in req.headers,
      sawClientIp: CLIENT_IP_HEADER in req.headers,
    });
  });
  return app;
}

describe('trustedClientIp (D-43)', () => {
  it('uses the forwarded client IP when the proxy secret matches', async () => {
    const res = await request(appWith(SECRET))
      .get('/ip')
      .set(PROXY_SECRET_HEADER, SECRET)
      .set(CLIENT_IP_HEADER, '203.0.113.7');
    expect(res.body.ip).toBe('203.0.113.7');
  });

  it('accepts IPv6 client addresses', async () => {
    const res = await request(appWith(SECRET))
      .get('/ip')
      .set(PROXY_SECRET_HEADER, SECRET)
      .set(CLIENT_IP_HEADER, '2001:db8::1');
    expect(res.body.ip).toBe('2001:db8::1');
  });

  it('ignores the client IP header when the secret is wrong', async () => {
    const res = await request(appWith(SECRET))
      .get('/ip')
      .set(PROXY_SECRET_HEADER, 'wrong')
      .set(CLIENT_IP_HEADER, '203.0.113.7');
    expect(res.body.ip).not.toBe('203.0.113.7');
  });

  it('ignores the client IP header when no secret is configured', async () => {
    const res = await request(appWith(undefined))
      .get('/ip')
      .set(PROXY_SECRET_HEADER, '')
      .set(CLIENT_IP_HEADER, '203.0.113.7');
    expect(res.body.ip).not.toBe('203.0.113.7');
  });

  it('ignores a value that is not an IP address', async () => {
    const res = await request(appWith(SECRET))
      .get('/ip')
      .set(PROXY_SECRET_HEADER, SECRET)
      .set(CLIENT_IP_HEADER, 'evil, 203.0.113.7');
    expect(res.body.ip).not.toContain('evil');
    expect(res.body.ip).not.toBe('203.0.113.7');
  });

  it('removes both headers so they never reach handlers or logs', async () => {
    const res = await request(appWith(SECRET))
      .get('/ip')
      .set(PROXY_SECRET_HEADER, SECRET)
      .set(CLIENT_IP_HEADER, '203.0.113.7');
    expect(res.body.sawSecret).toBe(false);
    expect(res.body.sawClientIp).toBe(false);
  });
});

describeDb('rate limits behind the frontend proxy (D-43)', () => {
  beforeEach(resetDb);

  it('counts logins per forwarded client IP, not per proxy', async () => {
    const app = createApp({ rateLimits: { redis: null }, proxySecret: SECRET });
    const login = (ip: string) =>
      request(app)
        .post('/auth/login')
        .set(PROXY_SECRET_HEADER, SECRET)
        .set(CLIENT_IP_HEADER, ip)
        .send({ email: 'nobody@example.test', password: 'wrong-password' });

    for (let i = 0; i < 10; i++) expect((await login('203.0.113.7')).status).toBe(401);
    expect((await login('203.0.113.7')).status).toBe(429);
    // Another visitor through the same proxy is not locked out.
    expect((await login('198.51.100.9')).status).toBe(401);
  });
});
