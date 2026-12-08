import { publishAlmostTurn } from '../../notifications/triggers';
import { logger } from '../../lib/logger';
import { type BroadcastOptions, publishQueue } from '../../realtime/broadcast';
import { forgetClinicPageOf } from '../public/public.service';

/**
 * Everything that follows a committed queue change, in one call so no route can forget a part:
 * the live broadcast (D-20), the "almost your turn" trigger (D-31) and dropping the cached clinic
 * page (D-46). Fire-and-forget; call it only after the transaction has committed.
 */
export function afterQueueChange(queueDayId: string, opts: BroadcastOptions = {}) {
  publishQueue(queueDayId, opts);
  publishAlmostTurn(queueDayId);
  forgetClinicPageOf(queueDayId).catch((err: unknown) => {
    logger.error({ err, queueDayId }, 'clinic page cache drop failed');
  });
}
