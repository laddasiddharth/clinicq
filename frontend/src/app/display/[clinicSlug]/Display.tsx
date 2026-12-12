'use client';

import type { PublicDisplayResponse, PublicQueueSnapshot, QueueTokenRef } from '@clinicq/shared';
import type { Locale } from '@clinicq/shared/locales';
import { useLocale, useTranslations } from 'next-intl';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { ConnectionBanner } from '@/components/ConnectionBanner';
import { announcementText, chime, onAudioRunning, speak, unlockAudio } from '@/lib/announce';
import { api } from '@/lib/api';
import { formatTime } from '@/lib/format';
import { type TokenCalled, useDisplayRoom } from '@/lib/socket';

/** Reload every 6 h: picks up new deploys and frees memory on TVs that run for days. */
const RELOAD_AFTER_MS = 6 * 60 * 60 * 1000;
/** How long a column glows after its token is called. */
const FLASH_MS = 8000;
/** Wait for the chime before speaking. */
const SPEAK_AFTER_MS = 1300;

type Doctor = PublicDisplayResponse['doctors'][number];

/**
 * Waiting-room TV. Starts from the server-rendered display, then follows the
 * clinic's display room: `queue:updated` for every doctor, `token:called` for chime + voice
 * (D-27). Snapshots are kept per doctor and never step back to an older version.
 */
export function Display({ initial }: { initial: PublicDisplayResponse }) {
  const t = useTranslations('Display');
  const tconn = useTranslations('Connection');
  const locale = useLocale();
  const [clinic, setClinic] = useState(initial.clinic);
  const [doctors, setDoctors] = useState<Doctor[]>(initial.doctors);
  const [flashing, setFlashing] = useState<Record<string, number>>({});
  const [soundBlocked, setSoundBlocked] = useState(false);

  const applySnapshot = useCallback((s: PublicQueueSnapshot) => {
    setDoctors((list) =>
      list.map((d) => {
        if (d.id !== s.doctorId) return d;
        const prev = d.snapshot;
        const newer = !prev || prev.queueDayId !== s.queueDayId || s.version >= prev.version;
        return newer ? { ...d, snapshot: s } : d;
      }),
    );
  }, []);

  const resync = useCallback(async () => {
    try {
      const fresh = await api<PublicDisplayResponse>(
        `/public/clinics/${encodeURIComponent(initial.clinic.slug)}/display`,
      );
      setClinic(fresh.clinic);
      setDoctors(fresh.doctors);
    } catch {
      // Keep showing the last state; the connection banner explains outages.
    }
  }, [initial.clinic.slug]);

  const onCalled = useCallback(
    (c: TokenCalled) => {
      setFlashing((f) => ({ ...f, [c.queueDayId]: Date.now() }));
      setTimeout(
        () =>
          setFlashing((f) => {
            const rest = { ...f };
            delete rest[c.queueDayId];
            return rest;
          }),
        FLASH_MS,
      );
      chime();
      if (new URLSearchParams(window.location.search).get('voice') !== 'off') {
        // The page's language when the TV has a voice for it, else English (D-27, D-47).
        const local = c.isPriority
          ? t('announceEmergency', { doctor: c.doctorName })
          : t('announce', { tokenNo: c.tokenNo, doctor: c.doctorName });
        setTimeout(() => {
          if (locale === 'en' || !speak(local, `${locale}-IN`)) {
            speak(announcementText(c.tokenNo, c.isPriority, c.doctorName));
          }
        }, SPEAK_AFTER_MS);
      }
    },
    [t, locale],
  );

  const { connectionState } = useDisplayRoom(initial.clinic.slug, {
    onSnapshot: applySnapshot,
    onCalled,
    onResync: () => void resync(),
  });

  // Sound: try to start without a click (kiosk autoplay); ask for a click only if blocked.
  useEffect(() => {
    let cancelled = false;
    let unsubscribe = () => {};
    void unlockAudio().then((ok) => {
      if (cancelled) return;
      setSoundBlocked(!ok);
      // Audio may start a moment later (after the button's click): hide the button then.
      if (!ok) unsubscribe = onAudioRunning(() => setSoundBlocked(false));
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  useWakeLock();

  useEffect(() => {
    const t = setTimeout(() => window.location.reload(), RELOAD_AFTER_MS);
    return () => clearTimeout(t);
  }, []);

  const clock = useClock(locale);

  return (
    <div className="flex flex-1 flex-col gap-4 p-6">
      <header className="flex items-baseline justify-between gap-6">
        <h1 className="text-[clamp(1.5rem,3vw,3.5rem)] font-bold">{clinic.name}</h1>
        <p className="text-[clamp(1.5rem,3vw,3.5rem)] font-semibold tabular-nums text-slate-300">
          {clock ?? ''}
        </p>
      </header>

      <ConnectionBanner
        state={connectionState}
        reconnectingTitle={tconn('reconnecting')}
        offlineTitle={tconn('offline')}
        reconnectingNote={t('reconnecting')}
        offlineNote={t('offline')}
      />

      {doctors.length === 0 ? (
        <p className="text-4xl text-slate-400">{t('noDoctors')}</p>
      ) : (
        <div
          className="grid flex-1 gap-6"
          style={{ gridTemplateColumns: `repeat(${Math.min(doctors.length, 4)}, minmax(0, 1fr))` }}
        >
          {doctors.map((d) => (
            <DoctorColumn
              key={d.id}
              doctor={d}
              flashing={!!d.snapshot && d.snapshot.queueDayId in flashing}
            />
          ))}
        </div>
      )}

      {soundBlocked && (
        <button
          type="button"
          onClick={async () => {
            // Inside the click: unlock the voice too, even if resume() is still on its way.
            speechSynthesis?.speak(new SpeechSynthesisUtterance(''));
            if (await unlockAudio()) setSoundBlocked(false);
          }}
          className="fixed inset-x-0 bottom-6 mx-auto w-fit rounded-2xl bg-amber-400 px-8 py-5 text-3xl font-bold text-slate-950 shadow-2xl"
        >
          {t('enableSound')}
        </button>
      )}
    </div>
  );
}

/** D-08: priority tokens show "E" instead of their number. */
const label = (t: QueueTokenRef) => (t.isPriority ? 'E' : String(t.tokenNo));

function DoctorColumn({ doctor, flashing }: { doctor: Doctor; flashing: boolean }) {
  const t = useTranslations('Display');
  const s = doctor.snapshot;
  // Hours are read when the page loads (it reloads every 6 h); an empty queue after the
  // doctor's last session says "Closed for today" rather than "Not started yet".
  const idleAfterHours = doctor.doneForToday && !s?.current && !s?.waitingCount;
  const note =
    s?.status === 'CLOSED' || (idleAfterHours && s?.status !== 'PAUSED')
      ? t('closed')
      : !s
        ? t('notStarted')
        : s.status === 'PAUSED'
          ? t('break')
          : null;

  return (
    <section
      aria-label={doctor.name}
      className={`flex flex-col items-center gap-4 rounded-3xl p-6 text-center transition-colors duration-500 ${
        flashing ? 'animate-pulse bg-teal-600 ring-8 ring-teal-300' : 'bg-slate-800'
      }`}
    >
      <h2 className="text-[clamp(1.5rem,2.6vw,3rem)] font-semibold">{doctor.name}</h2>
      <p className="text-[clamp(1rem,1.6vw,2rem)] uppercase tracking-widest text-slate-300">
        {t('nowServing')}
      </p>
      <p
        className="text-[clamp(5rem,14vw,16rem)] font-black leading-none tabular-nums"
        aria-live="polite"
      >
        {s?.current ? label(s.current) : '—'}
      </p>
      {note && <p className="text-[clamp(1.25rem,2vw,2.5rem)] text-amber-300">{note}</p>}
      {s && s.status !== 'CLOSED' && (
        <div className="mt-auto w-full">
          <p className="text-[clamp(1rem,1.6vw,2rem)] uppercase tracking-widest text-slate-300">
            {t('next')}
          </p>
          <p className="text-[clamp(2rem,4vw,5rem)] font-bold tabular-nums">
            {s.next.length ? s.next.map(label).join('  ·  ') : '—'}
          </p>
          <p className="text-[clamp(1rem,1.6vw,2rem)] text-slate-400">
            {t('waiting', { count: s.waitingCount })}
          </p>
        </div>
      )}
    </section>
  );
}

/** Clinic-time clock, updated every 10 s. Null on the server (no hydration mismatch). */
function useClock(locale: Locale): string | null {
  return useSyncExternalStore(
    (onChange) => {
      const t = setInterval(onChange, 10_000);
      return () => clearInterval(t);
    },
    () => formatTime(new Date(Math.floor(Date.now() / 60_000) * 60_000).toISOString(), locale),
    () => null,
  );
}

/** Keep the TV from sleeping; the lock is dropped when the tab is hidden, so take it again. */
function useWakeLock() {
  useEffect(() => {
    let lock: WakeLockSentinel | null = null;
    let cancelled = false;
    const acquire = async () => {
      if (cancelled || document.visibilityState !== 'visible' || !('wakeLock' in navigator)) return;
      try {
        lock = await navigator.wakeLock.request('screen');
      } catch {
        // Not allowed (e.g. battery saver); the TV's own settings should keep it on.
      }
    };
    void acquire();
    document.addEventListener('visibilitychange', acquire);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', acquire);
      void lock?.release();
    };
  }, []);
}
