'use client';

import type { TokenView, WaitEstimate } from '@clinicq/shared';
import { useLocale, useTranslations } from 'next-intl';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ConnectionBanner } from '@/components/ConnectionBanner';
import { Alert, Button } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useErrorText } from '@/lib/errorText';
import { formatDate, formatTime } from '@/lib/format';
import { useQueueRoom } from '@/lib/socket';
import { listensForUpdates } from './liveness';

/** Statuses that can still change, so the page keeps listening. */
const LIVE: ReadonlySet<TokenView['status']> = new Set(['WAITING', 'CALLED', 'SKIPPED']);
const CANCELLABLE: ReadonlySet<TokenView['status']> = new Set(['WAITING', 'SKIPPED']);

/**
 * The live part of the token page. The server renders the first `TokenView`;
 * this keeps it current: every `queue:updated` on the public room is a hint to re-fetch
 * `/public/tokens/:id`, so "people ahead" and the wait stay computed on the server.
 */
export function TokenStatus({ initial }: { initial: TokenView }) {
  const t = useTranslations('Token');
  const tc = useTranslations('Common');
  const tconn = useTranslations('Connection');
  const locale = useLocale();
  const errorText = useErrorText();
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
    listensForUpdates(token) ? token.queue.queueDayId : null,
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
      setError(err instanceof ApiError ? errorText(err) : t('cancelFailed'));
      void refetch();
    } finally {
      setCancelling(false);
    }
  }

  /** The status line in the page's language; the English one when the code is unknown. */
  const message = token.messageCode ? t(`message.${token.messageCode}`) : token.message;
  const wait = (e: WaitEstimate) =>
    e.lowMin === 0 && e.highMin <= 5
      ? tc('waitUnder5')
      : tc('waitRange', { low: e.lowMin, high: e.highMin });
  const kind = booked(token) ? 'booking' : 'token';

  if (token.status === 'CALLED') return <YourTurn token={token} message={message} />;

  const waiting = token.status === 'WAITING';
  // Booked for a later day (D-40): the number is set, the line forms on the day.
  const isBooked = booked(token);
  const next = waiting && !isBooked && token.peopleAhead === 0;

  return (
    <div className="flex flex-col gap-5">
      {live && (
        <ConnectionBanner
          state={connectionState}
          reconnectingTitle={tconn('reconnecting')}
          offlineTitle={tconn('offline')}
          reconnectingNote={tconn('reconnectingNote')}
          offlineNote={tconn('offlineNote')}
        />
      )}

      <header>
        <p className="text-slate-600">
          {token.clinic.name} · {token.doctor.name}
        </p>
        <p className="text-slate-600">{token.patientName}</p>
      </header>

      <section
        aria-label={t('yourToken')}
        className={`flex flex-col items-center gap-1 rounded-2xl p-6 text-center ${
          next ? 'bg-amber-100' : 'bg-slate-100'
        }`}
      >
        <p className="text-lg font-medium">{t('yourToken')}</p>
        <p className="text-8xl font-bold leading-none tabular-nums">{token.tokenNo}</p>
        <p className="mt-2 text-lg font-semibold">
          {isBooked ? t('booked') : t(`status.${token.status}`)}
          {token.isPriority && ` · ${t('priority')}`}
        </p>
      </section>

      {message && (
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
          {message}
        </p>
      )}

      {isBooked && (
        <section className="flex flex-col gap-2 rounded-xl border border-teal-200 bg-teal-50 p-4 text-teal-950">
          <p className="text-2xl font-semibold">
            {t('bookedFor', { date: formatDate(token.date, locale) })}
          </p>
          {token.startsAt && (
            <p>
              {t('doctorStartsAt', {
                doctor: token.doctor.name,
                time: formatTime(token.startsAt, locale),
              })}
            </p>
          )}
          <p>{t('onTheDay')}</p>
        </section>
      )}

      {waiting && !isBooked && (
        <dl className="grid grid-cols-2 gap-3">
          <div className="rounded-xl border border-slate-200 p-4">
            <dt className="text-slate-600">{t('nowServing')}</dt>
            <dd className="text-3xl font-bold tabular-nums">{token.queue.currentTokenNo ?? '—'}</dd>
          </div>
          <div className="rounded-xl border border-slate-200 p-4">
            <dt className="text-slate-600">{t('ahead')}</dt>
            <dd className="text-3xl font-bold tabular-nums">{token.peopleAhead}</dd>
          </div>
          {token.estimate && (
            <div className="col-span-2 rounded-xl border border-slate-200 p-4">
              <dt className="text-slate-600">{t('estimatedWait')}</dt>
              <dd className="text-3xl font-bold">{wait(token.estimate)}</dd>
              <dd className="mt-1 text-base text-slate-500">
                {t('perPatient', {
                  minutes: token.estimate.avgConsultMinutes,
                  count: token.peopleAhead,
                })}
              </dd>
            </div>
          )}
        </dl>
      )}

      {waiting && token.alerts.telegramUrl && (
        <TelegramAlerts
          url={token.alerts.telegramUrl}
          linked={token.alerts.telegramLinked}
          onTheDay={isBooked}
        />
      )}

      {error && <Alert>{error}</Alert>}

      {CANCELLABLE.has(token.status) &&
        (confirming ? (
          <div className="flex flex-col gap-3 rounded-xl border border-rose-200 p-4">
            <p className="text-lg font-semibold">
              {t('cancelQuestion', { kind, tokenNo: token.tokenNo })}
            </p>
            <p>{t('cancelWarning')}</p>
            <Button variant="danger" onClick={cancel} disabled={cancelling}>
              {cancelling ? t('cancelling') : t('confirmCancel', { kind })}
            </Button>
            <Button variant="secondary" onClick={() => setConfirming(false)} disabled={cancelling}>
              {t('keep', { kind })}
            </Button>
          </div>
        ) : (
          <Button variant="secondary" onClick={() => setConfirming(true)}>
            {t('cancel', { kind })}
          </Button>
        ))}

      <p className="text-center text-base text-slate-500" suppressHydrationWarning>
        {live
          ? t('updatedLive', { time: formatTime(updatedAt, locale) })
          : t('updated', { time: formatTime(updatedAt, locale) })}
      </p>
      <Link href={`/c/${token.clinic.slug}`} className="text-center text-teal-800 underline">
        {t('backTo', { clinic: token.clinic.name })}
      </Link>
    </div>
  );
}

/** Booked for a later day (D-40). */
const booked = (token: TokenView) => token.status === 'WAITING' && token.isFuture;

/** Full-screen "go in now" view: readable from arm's length, hard to miss. */
function YourTurn({ token, message }: { token: TokenView; message: string | null }) {
  const t = useTranslations('Token');
  return (
    <section
      role="alert"
      aria-label={t('yourTurn')}
      className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-4 bg-teal-700 p-6 text-center text-white"
    >
      <p className="text-3xl font-bold">{t('yourTurn')}</p>
      <p className="text-9xl font-bold leading-none tabular-nums">{token.tokenNo}</p>
      <p className="text-2xl">{token.doctor.name}</p>
      {message && <p className="text-xl">{message}</p>}
      <p className="text-lg text-teal-100">{token.clinic.name}</p>
    </section>
  );
}

/**
 * Telegram alerts (D-34): a deep link that opens the clinic's bot with this token. Coming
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
  const t = useTranslations('Token');
  const day = onTheDay ? 'yes' : 'no';
  if (linked) {
    return (
      <p className="rounded-xl bg-sky-50 p-4 text-sky-900">{t('telegramOn', { onTheDay: day })}</p>
    );
  }
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="flex min-h-12 flex-col items-center justify-center rounded-xl border border-sky-600 px-5 py-3 text-center text-lg font-semibold text-sky-800 hover:bg-sky-50"
    >
      {t('telegramGet')}
      <span className="text-base font-normal text-slate-600">
        {t('telegramFree', { onTheDay: day })}
      </span>
    </a>
  );
}
