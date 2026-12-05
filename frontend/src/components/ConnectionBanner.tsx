'use client';

import type { ConnectionState } from '@/lib/socket';

const COPY = {
  reconnecting: {
    styles: 'border-amber-300 bg-amber-50 text-amber-950',
    title: 'Reconnecting…',
  },
  offline: {
    styles: 'border-rose-300 bg-rose-50 text-rose-950',
    title: 'Offline',
  },
} as const;

/**
 * Live-connection status (D-22): yellow "Reconnecting…" while a dropped socket retries,
 * red "Offline" after 10 s or when the device has no network. Nothing while connected.
 * Pass `offlineNote` to say what the page does about it (the panel disables its buttons).
 */
export function ConnectionBanner({
  state,
  reconnectingNote = 'Live updates paused. The page will catch up when the connection is back.',
  offlineNote = 'No connection. Check the internet; this page will update when it is back.',
}: {
  state: ConnectionState;
  reconnectingNote?: string;
  offlineNote?: string;
}) {
  // Rendered always (empty when fine) so screen readers announce changes in the live region.
  const copy = state === 'reconnecting' || state === 'offline' ? COPY[state] : null;
  return (
    <div role="status" aria-live="polite">
      {copy && (
        <div className={`rounded-xl border p-4 text-lg ${copy.styles}`}>
          <p className="font-semibold">{copy.title}</p>
          <p>{state === 'offline' ? offlineNote : reconnectingNote}</p>
        </div>
      )}
    </div>
  );
}
