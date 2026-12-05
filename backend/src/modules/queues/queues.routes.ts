import { QueueActionInput, type StaffQueueSnapshot, UndoInput } from '@clinicq/shared';
import { type Request, type Response, Router } from 'express';
import { routeParam } from '../../lib/params';
import { requireAuth, requireRole } from '../../middleware/auth';
import { assertQueueDayInClinic, staffOf } from '../../middleware/scopeClinic';
import { callNext, close, pause, type QueueActionResult, resume, undo } from './queues.actions';
import { afterQueueChange } from './queues.after';

type QueueAction = (input: {
  queueDayId: string;
  expectedVersion: number;
  staffId: string;
}) => Promise<QueueActionResult>;

/** Load the queue through the clinic scope, run the action, answer with the staff snapshot. */
function handle(action: QueueAction) {
  return async (req: Request, res: Response) => {
    const staff = staffOf(req);
    const queueDay = await assertQueueDayInClinic(staff, routeParam(req, 'queueDayId'));
    const { expectedVersion } = QueueActionInput.parse(req.body);
    const result = await action({ queueDayId: queueDay.id, expectedVersion, staffId: staff.id });
    afterQueueChange(queueDay.id, { called: result.called }); // after commit (D-20, D-31)
    const body: StaffQueueSnapshot = result.snapshot;
    res.json(body);
  };
}

/** Staff queue actions (Phase 1.5). Mounted at /queues. */
export function createQueuesRouter() {
  const router = Router();
  router.use(requireAuth);

  const desk = requireRole('OWNER', 'RECEPTIONIST');

  router.post(
    '/:queueDayId/next',
    requireRole('OWNER', 'RECEPTIONIST', 'DOCTOR'),
    handle(callNext),
  );
  router.post('/:queueDayId/pause', desk, handle(pause));
  router.post('/:queueDayId/resume', desk, handle(resume));
  router.post('/:queueDayId/close', desk, handle(close));
  router.post('/:queueDayId/undo', desk, async (req, res) => {
    const staff = staffOf(req);
    const queueDay = await assertQueueDayInClinic(staff, routeParam(req, 'queueDayId'));
    const { expectedVersion, eventId } = UndoInput.parse(req.body);
    const result = await undo({
      queueDayId: queueDay.id,
      expectedVersion,
      eventId,
      staffId: staff.id,
    });
    afterQueueChange(queueDay.id); // after commit (D-20, D-31)
    const body: StaffQueueSnapshot = result.snapshot;
    res.json(body);
  });

  return router;
}
