'use client';

import type { ConnectionState } from '@/lib/socket';

const STYLES = {
  reconnecting: 'border-amber-300 bg-amber-50 text-amber-950',
  offline: 'border-rose-300 bg-rose-50 text-rose-950',
} as const;

/**
 * Live-connection status (D-22): yellow "Reconnecting…" while a dropped socket retries,
 * red "Offline" after 10 s or when the device has no network. Nothing while connected.
 * Pass `offlineNote` to say what the page does about it (the panel disables its buttons).
 * English by default (staff pages); patient pages and the TV pass their language's text (D-47).
 */
export function ConnectionBanner({
  state,
  reconnectingTitle = 'Reconnecting…',
  offlineTitle = 'Offline',
  reconnectingNote = 'Live updates paused. The page will catch up when the connection is back.',
  offlineNote = 'No connection. Check the internet; this page will update when it is back.',
}: {
  state: ConnectionState;
  reconnectingTitle?: string;
  offlineTitle?: string;
  reconnectingNote?: string;
  offlineNote?: string;
}) {
  // Rendered always (empty when fine) so screen readers announce changes in the live region.
  const down = state === 'reconnecting' || state === 'offline';
  return (
    <div role="status" aria-live="polite">
      {down && (
        <div className={`rounded-xl border p-4 text-lg ${STYLES[state]}`}>
          <p className="font-semibold">{state === 'offline' ? offlineTitle : reconnectingTitle}</p>
          <p>{state === 'offline' ? offlineNote : reconnectingNote}</p>
        </div>
      )}
    </div>
  );
}
