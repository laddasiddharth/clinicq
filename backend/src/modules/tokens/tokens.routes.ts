import { QueueActionInput, type StaffQueueSnapshot } from '@clinicq/shared';
import { type Request, type Response, Router } from 'express';
import { routeParam } from '../../lib/params';
import { requireAuth, requireRole } from '../../middleware/auth';
import { assertTokenInClinic, staffOf } from '../../middleware/scopeClinic';
import { done, type QueueActionResult, recall, skip } from '../queues/queues.actions';
import { afterQueueChange } from '../queues/queues.after';

type TokenAction = (input: {
  queueDayId: string;
  tokenId: string;
  expectedVersion: number;
  staffId: string;
}) => Promise<QueueActionResult>;

function handle(action: TokenAction) {
  return async (req: Request, res: Response) => {
    const staff = staffOf(req);
    const token = await assertTokenInClinic(staff, routeParam(req, 'id'));
    const { expectedVersion } = QueueActionInput.parse(req.body);
    const result = await action({
      queueDayId: token.queueDayId,
      tokenId: token.id,
      expectedVersion,
      staffId: staff.id,
    });
    afterQueueChange(token.queueDayId, { called: result.called }); // after commit (D-20, D-31)
    const body: StaffQueueSnapshot = result.snapshot;
    res.json(body);
  };
}

/** Staff actions on one token (Phase 1.5). Mounted at /tokens. */
export function createTokensRouter() {
  const router = Router();
  router.use(requireAuth, requireRole('OWNER', 'RECEPTIONIST', 'DOCTOR'));

  router.post('/:id/skip', handle(skip));
  router.post('/:id/recall', handle(recall));
  router.post('/:id/done', handle(done));

  return router;
}
