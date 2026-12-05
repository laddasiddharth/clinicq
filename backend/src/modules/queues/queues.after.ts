import { publishAlmostTurn } from '../../notifications/triggers';
import { type BroadcastOptions, publishQueue } from '../../realtime/broadcast';

/**
 * Everything that follows a committed queue change, in one call so no route can forget a part:
 * the live broadcast (D-20) and the "almost your turn" trigger (D-31). Fire-and-forget; call it
 * only after the transaction has committed.
 */
export function afterQueueChange(queueDayId: string, opts: BroadcastOptions = {}) {
  publishQueue(queueDayId, opts);
  publishAlmostTurn(queueDayId);
}
