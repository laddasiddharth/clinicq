'use client';

import { Alert, Button } from '@/components/ui';
import type { OutboxNotice } from './useStaffQueue';

const WHY: Record<NonNullable<OutboxNotice>['reason'], string> = {
  stale: 'The queue changed on another device while you were offline',
  mismatch: 'The server’s queue did not match this screen',
  rejected: 'The server refused an action',
  expired: 'They were more than 15 minutes old',
};

/**
 * Offline queue actions (D-50): what is waiting to be sent, and what was not sent after a
 * reconnect, with why. The "not sent" notice stays until dismissed: the receptionist must see it.
 */
export function OutboxBar({
  labels,
  sending,
  notice,
  onDismiss,
}: {
  labels: string[];
  sending: boolean;
  notice: OutboxNotice;
  onDismiss: () => void;
}) {
  return (
    <>
      {labels.length > 0 && (
        <div
          role="status"
          className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-amber-950"
        >
          <p className="font-semibold">
            {sending
              ? 'Sending…'
              : `${labels.length} ${labels.length === 1 ? 'action' : 'actions'} not sent yet`}
          </p>
          <p>
            {labels.join(' → ')}. The list below already shows them; they are sent in this order
            when the connection is back.
          </p>
        </div>
      )}
      {notice && (
        <div className="flex flex-col gap-2">
          <Alert>
            {WHY[notice.reason]}
            {notice.message ? ` (${notice.message})` : ''}, so{' '}
            {notice.labels.length === 1 ? 'this was' : 'these were'} not sent:{' '}
            <strong>{notice.labels.join(' → ')}</strong>. The list now shows the queue as it really
            is. Check it before calling anyone.
          </Alert>
          <Button variant="secondary" className="self-start" onClick={onDismiss}>
            OK
          </Button>
        </div>
      )}
    </>
  );
}
