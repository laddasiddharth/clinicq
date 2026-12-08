import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../app';
import { createOutboxNotifier, OUTBOX_LIMIT } from './outbox';

describe('outbox notifier (D-48)', () => {
  it('keeps what it sends, newest last, per recipient', async () => {
    const n = createOutboxNotifier();
    await n.send('+919000000001', 'first', 'OTP');
    await n.send('+919000000002', 'other');
    await n.send('+919000000001', 'second', 'ALMOST_TURN');

    expect(n.channel).toBe('test');
    expect(n.messages('+919000000001').map((m) => [m.message, m.kind])).toEqual([
      ['first', 'OTP'],
      ['second', 'ALMOST_TURN'],
    ]);
    expect(n.messages('+919000000009')).toEqual([]);
  });

  it('forgets the oldest messages past its limit', async () => {
    const n = createOutboxNotifier();
    for (let i = 0; i <= OUTBOX_LIMIT; i++) await n.send('+919000000001', `m${i}`);
    const kept = n.messages('+919000000001');
    expect(kept).toHaveLength(OUTBOX_LIMIT);
    expect(kept[0]!.message).toBe('m1');
  });
});

describe('GET /test/outbox (D-48)', () => {
  it('returns the messages sent to a number', async () => {
    const outbox = createOutboxNotifier();
    await outbox.send('+919000000001', '123456 is your ClinicQ verification code.', 'OTP');
    const app = createApp({ outbox });

    const res = await request(app).get('/test/outbox').query({ to: '+919000000001' });

    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.messages).toEqual([
      expect.objectContaining({
        to: '+919000000001',
        message: '123456 is your ClinicQ verification code.',
        kind: 'OTP',
      }),
    ]);
  });

  it('needs a recipient', async () => {
    const res = await request(createApp({ outbox: createOutboxNotifier() })).get('/test/outbox');
    expect(res.status).toBe(400);
  });

  it('does not exist unless the server runs the test notifier', async () => {
    const res = await request(createApp()).get('/test/outbox').query({ to: '+919000000001' });
    expect(res.status).toBe(404);
  });
});
