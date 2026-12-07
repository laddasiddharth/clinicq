'use client';

import type { TokenView } from '@clinicq/shared';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ConnectionBanner } from '@/components/ConnectionBanner';
import { Alert, Button } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { formatDate, formatTime, formatWait, people } from '@/lib/format';
import { useQueueRoom } from '@/lib/socket';

const STATUS_LABEL: Record<TokenView['status'], string> = {
  WAITING: 'Waiting',
  CALLED: 'Your turn',
  DONE: 'Done',
  SKIPPED: 'Missed',
  CANCELLED: 'Cancelled',
};

/** Statuses that can still change, so the page keeps listening. */
const LIVE: ReadonlySet<TokenView['status']> = new Set(['WAITING', 'CALLED', 'SKIPPED']);
const CANCELLABLE: ReadonlySet<TokenView['status']> = new Set(['WAITING', 'SKIPPED']);

/**
 * The live part of the token page (Phase 2.3). The server renders the first `TokenView`;
 * this keeps it current: every `queue:updated` on the public room is a hint to re-fetch
 * `/public/tokens/:id`, so "people ahead" and the wait stay computed on the server.
 */
export function TokenStatus({ initial }: { initial: TokenView }) {
  const [token, setToken] = useState(initial);
  const [updatedAt, setUpdatedAt] = useState(() => new Date().toISOString());
  const [confirming, setConfirming] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // One fetch at a time; updates that arrive meanwhile cause exactly one more.
  const inFlight = useRef(false);
  const again = useRef(false);
  const refetch = useCallback(async () => {
    if (inFlight.current) {
      again.current = true;
      return;
    }
    inFlight.current = true;
    try {
      do {
        again.current = false;
        const next = await api<TokenView>(`/public/tokens/${initial.id}`);
        setToken(next);
        setUpdatedAt(new Date().toISOString());
      } while (again.current);
    } catch {
      // Keep showing the last known state; the connection banner explains outages.
    } finally {
      inFlight.current = false;
    }
  }, [initial.id]);

  const live = LIVE.has(token.status);
  const { connectionState } = useQueueRoom(
    live ? token.queue.queueDayId : null,
    'queue',
    () => void refetch(),
    { onResync: () => void refetch(), version: token.queue.version },
  );

  // Phones kill background sockets: catch up when the tab is shown again.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refetch();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [refetch]);

  // Buzz once when the token turns CALLED (not when the page opens on an already-called token).
  const prevStatus = useRef(initial.status);
  useEffect(() => {
    if (token.status === 'CALLED' && prevStatus.current !== 'CALLED') {
      navigator.vibrate?.([300, 150, 300, 150, 300]);
    }
    prevStatus.current = token.status;
  }, [token.status]);

  async function cancel() {
    setCancelling(true);
    setError(null);
    try {
      setToken(await api<TokenView>(`/public/tokens/${token.id}`, { method: 'DELETE' }));
      setUpdatedAt(new Date().toISOString());
      setConfirming(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not cancel. Try again.');
      void refetch();
    } finally {
      setCancelling(false);
    }
  }

  if (token.status === 'CALLED') return <YourTurn token={token} />;

  const waiting = token.status === 'WAITING';
  // Booked for a later day (D-40): the number is set, the line forms on the day.
  const booked = waiting && token.isFuture;
  const next = waiting && !booked && token.peopleAhead === 0;

  return (
    <div className="flex flex-col gap-5">
      {live && <ConnectionBanner state={connectionState} />}

      <header>
        <p className="text-slate-600">
          {token.clinic.name} · {token.doctor.name}
        </p>
        <p className="text-slate-600">{token.patientName}</p>
      </header>

      <section
        aria-label="Your token"
        className={`flex flex-col items-center gap-1 rounded-2xl p-6 text-center ${
          next ? 'bg-amber-100' : 'bg-slate-100'
        }`}
      >
        <p className="text-lg font-medium">Your token</p>
        <p className="text-8xl font-bold leading-none tabular-nums">{token.tokenNo}</p>
        <p className="mt-2 text-lg font-semibold">
          {booked ? 'Booked' : STATUS_LABEL[token.status]}
          {token.isPriority && ' · Priority'}
        </p>
      </section>

      {token.message && (
        <p
          role="status"
          className={`rounded-xl p-4 text-center text-xl font-semibold ${
            token.status === 'DONE'
              ? 'bg-teal-50 text-teal-900'
              : token.status === 'SKIPPED' || token.status === 'CANCELLED'
                ? 'bg-rose-50 text-rose-900'
                : 'bg-amber-50 text-amber-900'
          }`}
        >
          {token.message}
        </p>
      )}

      {booked && (
        <section className="flex flex-col gap-2 rounded-xl border border-teal-200 bg-teal-50 p-4 text-teal-950">
          <p className="text-2xl font-semibold">Booked for {formatDate(token.date)}</p>
          {token.startsAt && (
            <p>
              {token.doctor.name} starts at {formatTime(token.startsAt)}.
            </p>
          )}
          <p>On the day, this page shows how many people are ahead of you and your wait.</p>
        </section>
      )}

      {waiting && !booked && (
        <dl className="grid grid-cols-2 gap-3">
          <div className="rounded-xl border border-slate-200 p-4">
            <dt className="text-slate-600">Now serving</dt>
            <dd className="text-3xl font-bold tabular-nums">{token.queue.currentTokenNo ?? '—'}</dd>
          </div>
          <div className="rounded-xl border border-slate-200 p-4">
            <dt className="text-slate-600">Ahead of you</dt>
            <dd className="text-3xl font-bold tabular-nums">{token.peopleAhead}</dd>
          </div>
          {token.estimate && (
            <div className="col-span-2 rounded-xl border border-slate-200 p-4">
              <dt className="text-slate-600">Estimated wait</dt>
              <dd className="text-3xl font-bold">{formatWait(token.estimate)}</dd>
              <dd className="mt-1 text-base text-slate-500">
                About {token.estimate.avgConsultMinutes} min per patient ·{' '}
                {people(token.peopleAhead)} ahead
              </dd>
            </div>
          )}
        </dl>
      )}

      {waiting && token.alerts.telegramUrl && (
        <TelegramAlerts
          url={token.alerts.telegramUrl}
          linked={token.alerts.telegramLinked}
          onTheDay={booked}
        />
      )}

      {error && <Alert>{error}</Alert>}

      {CANCELLABLE.has(token.status) &&
        (confirming ? (
          <div className="flex flex-col gap-3 rounded-xl border border-rose-200 p-4">
            <p className="text-lg font-semibold">
              Cancel {booked ? 'booking' : 'token'} {token.tokenNo}?
            </p>
            <p>You will lose your place in the queue. This can&apos;t be undone.</p>
            <Button variant="danger" onClick={cancel} disabled={cancelling}>
              {cancelling ? 'Cancelling…' : `Yes, cancel my ${booked ? 'booking' : 'token'}`}
            </Button>
            <Button variant="secondary" onClick={() => setConfirming(false)} disabled={cancelling}>
              Keep my {booked ? 'booking' : 'token'}
            </Button>
          </div>
        ) : (
          <Button variant="secondary" onClick={() => setConfirming(true)}>
            Cancel my {booked ? 'booking' : 'token'}
          </Button>
        ))}

      <p className="text-center text-base text-slate-500" suppressHydrationWarning>
        {live
          ? `Updated ${formatTime(updatedAt)}. This page updates by itself — keep it open.`
          : `Updated ${formatTime(updatedAt)}.`}
      </p>
      <Link href={`/c/${token.clinic.slug}`} className="text-center text-teal-800 underline">
        Back to {token.clinic.name}
      </Link>
    </div>
  );
}

/** Full-screen "go in now" view: readable from arm's length, hard to miss. */
function YourTurn({ token }: { token: TokenView }) {
  return (
    <section
      role="alert"
      aria-label="It's your turn"
      className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-4 bg-teal-700 p-6 text-center text-white"
    >
      <p className="text-3xl font-bold">It&apos;s your turn</p>
      <p className="text-9xl font-bold leading-none tabular-nums">{token.tokenNo}</p>
      <p className="text-2xl">{token.doctor.name}</p>
      {token.message && <p className="text-xl">{token.message}</p>}
      <p className="text-lg text-teal-100">{token.clinic.name}</p>
    </section>
  );
}

/**
 * Telegram alerts (3.5, D-34): a deep link that opens the clinic's bot with this token. Coming
 * back to the page re-fetches (visibilitychange), so "linked" shows up by itself.
 */
function TelegramAlerts({
  url,
  linked,
  onTheDay,
}: {
  url: string;
  linked: boolean;
  /** A booking for a later day: the alert comes on that day. */
  onTheDay: boolean;
}) {
  if (linked) {
    return (
      <p className="rounded-xl bg-sky-50 p-4 text-sky-900">
        Telegram alerts are on. We&apos;ll message you there when it&apos;s almost your turn
        {onTheDay ? ' on the day' : ''}.
      </p>
    );
  }
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="flex min-h-12 flex-col items-center justify-center rounded-xl border border-sky-600 px-5 py-3 text-center text-lg font-semibold text-sky-800 hover:bg-sky-50"
    >
      Get alerts on Telegram
      <span className="text-base font-normal text-slate-600">
        Free. We&apos;ll message you when 2 people are ahead of you
        {onTheDay ? ', on the day' : ''}.
      </span>
    </a>
  );
}
