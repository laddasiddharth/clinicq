import { OutboxQuery } from '@clinicq/shared';
import { Router } from 'express';
import type { OutboxNotifier } from './outbox';

/** GET /test/outbox?to=<phone> — mounted only when the server runs the test notifier (D-48). */
export function createOutboxRouter(outbox: OutboxNotifier) {
  const router = Router();
  router.get('/outbox', (req, res) => {
    const { to } = OutboxQuery.parse(req.query);
    res.set('Cache-Control', 'no-store');
    res.json({ messages: outbox.messages(to) });
  });
  return router;
}
