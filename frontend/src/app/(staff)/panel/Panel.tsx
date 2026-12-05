'use client';

import type {
  AuthResponse,
  StaffDoctor,
  StaffProfile,
  StaffQueueSnapshot,
  StaffTokenRow,
} from '@clinicq/shared';
import { useRouter } from 'next/navigation';
import { type ReactNode, useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { ConnectionBanner } from '@/components/ConnectionBanner';
import { Alert, Button } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { formatTime } from '@/lib/format';
import { useQueueRoom } from '@/lib/socket';
import { WalkInForm } from './WalkInForm';

type Toast = { text: string; tone: 'info' | 'error' } | null;

/**
 * Reception panel (F4/F5/F6). Live through the queue's staff room (Phase 2.4): snapshots from the
 * socket, from action responses and from 409s all go through `apply`, which never steps back to
 * an older version. Every action sends `expectedVersion`; on 409 STALE_STATE the server's fresh
 * snapshot is applied and a toast explains why nothing happened (DECISIONS "Running the queue").
 * Offline (D-22) disables every action. Shortcuts N/S/D/U mirror the buttons (D-25).
 */
export function Panel() {
  const router = useRouter();
  const [staff, setStaff] = useState<StaffProfile | null>(null);
  const [doctors, setDoctors] = useState<StaffDoctor[]>([]);
  const [doctorId, setDoctorId] = useState<string | null>(null);
  const [snap, setSnap] = useState<StaffQueueSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<Toast>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const showToast = useCallback((text: string, tone: 'info' | 'error' = 'info') => {
    setToast({ text, tone });
  }, []);

  // The doctor on screen, for dropping late snapshots of a doctor we've switched away from.
  const doctorRef = useRef(doctorId);
  useEffect(() => {
    doctorRef.current = doctorId;
  }, [doctorId]);

  /** Show a snapshot unless it is for another doctor or older than what is shown. */
  const apply = useCallback((next: StaffQueueSnapshot) => {
    if (next.doctorId !== doctorRef.current) return;
    setSnap((prev) =>
      !prev || prev.queueDayId !== next.queueDayId || next.version >= prev.version ? next : prev,
    );
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(t);
  }, [toast]);

  // Who am I, and which doctors can I see?
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { staff: me } = await api<AuthResponse>('/auth/me');
        const { doctors: all } = await api<{ doctors: StaffDoctor[] }>('/doctors');
        if (cancelled) return;
        const visible = me.role === 'DOCTOR' ? all.filter((d) => d.id === me.doctorId) : all;
        const active = visible.filter((d) => d.isActive);
        setStaff(me);
        setDoctors(active);
        setDoctorId(me.doctorId ?? active[0]?.id ?? null);
      } catch (err) {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) router.replace('/login');
        else setLoadError(err instanceof ApiError ? err.message : 'Could not load the panel.');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [router]);

  const loadToday = useCallback(
    async (id: string) => {
      try {
        apply(await api<StaffQueueSnapshot>(`/doctors/${id}/today`));
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) router.replace('/login');
        else
          showToast(err instanceof ApiError ? err.message : 'Could not load the queue.', 'error');
      }
    },
    [apply, router, showToast],
  );

  const { connectionState, joinError } = useQueueRoom(snap?.queueDayId ?? null, 'staff', apply, {
    // After every (re)join: the socket may have missed changes, REST is the truth.
    onResync: () => {
      if (doctorRef.current) void loadToday(doctorRef.current);
    },
    version: snap?.version,
  });
  const offline = connectionState === 'offline';

  // Session gone (logged out elsewhere or expired): same as a 401 from REST.
  useEffect(() => {
    if (joinError === 'UNAUTHORIZED') router.replace('/login');
  }, [joinError, router]);

  useEffect(() => {
    if (!doctorId) return;
    let cancelled = false;
    api<StaffQueueSnapshot>(`/doctors/${doctorId}/today`)
      .then((s) => {
        if (!cancelled) setSnap(s);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) router.replace('/login');
        else
          showToast(err instanceof ApiError ? err.message : 'Could not load the queue.', 'error');
      });
    return () => {
      cancelled = true;
    };
  }, [doctorId, router, showToast]);

  /** POST a queue action with the version we last saw. One at a time (buttons disabled). */
  async function act(path: string, extra: Record<string, unknown> = {}) {
    if (!snap || busy || offline) return;
    setBusy(true);
    try {
      apply(
        await api<StaffQueueSnapshot>(path, {
          method: 'POST',
          body: { expectedVersion: snap.version, ...extra },
        }),
      );
    } catch (err) {
      if (err instanceof ApiError && err.code === 'STALE_STATE') {
        const fresh = (err.details as { snapshot?: StaffQueueSnapshot } | undefined)?.snapshot;
        if (fresh) apply(fresh);
        showToast('Queue was updated on another device. Check the list and try again.');
      } else if (err instanceof ApiError && err.status === 401) {
        router.replace('/login');
      } else {
        showToast(err instanceof ApiError ? err.message : 'Something went wrong.', 'error');
      }
    } finally {
      setBusy(false);
    }
  }

  async function logout() {
    await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
    router.replace('/login');
  }

  if (loadError) {
    return (
      <main className="p-6">
        <Alert>{loadError}</Alert>
      </main>
    );
  }
  if (!staff) return <main className="p-6 text-slate-500">Loading…</main>;

  const isDesk = staff.role !== 'DOCTOR';

  return (
    <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-4 p-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm font-semibold uppercase tracking-wide text-teal-700">
            {staff.clinicName}
          </p>
          <h1 className="text-2xl font-bold">Reception panel</h1>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-slate-600">{staff.name}</span>
          <Button variant="secondary" onClick={logout}>
            Log out
          </Button>
        </div>
      </header>

      {doctors.length > 1 && (
        <nav aria-label="Doctors" className="flex flex-wrap gap-2">
          {doctors.map((d) => (
            <button
              key={d.id}
              type="button"
              aria-current={d.id === doctorId ? 'page' : undefined}
              onClick={() => {
                setSnap(null);
                setDoctorId(d.id);
              }}
              className="min-h-12 rounded-xl border border-slate-300 px-4 font-semibold aria-[current=page]:border-teal-700 aria-[current=page]:bg-teal-700 aria-[current=page]:text-white"
            >
              {d.name}
            </button>
          ))}
        </nav>
      )}

      {doctors.length === 0 && <Alert tone="info">No active doctors in this clinic.</Alert>}

      {joinError && joinError !== 'UNAUTHORIZED' && (
        <Alert>Live updates are not available for this queue ({joinError}). Reload the page.</Alert>
      )}

      <ConnectionBanner
        state={connectionState}
        reconnectingNote="Live updates paused. You can keep working; the list will catch up."
        offlineNote="No connection. Buttons are off until it is back, so nobody acts on an old list."
      />

      {toast && (
        <div className="fixed inset-x-0 bottom-4 z-10 mx-auto w-fit max-w-[90vw]">
          <Alert tone={toast.tone}>{toast.text}</Alert>
        </div>
      )}

      {doctorId && !snap && <p className="text-slate-500">Loading queue…</p>}

      {snap && (
        <QueueView snap={snap} busy={busy || offline} isDesk={isDesk} act={act} onWalkIn={apply} />
      )}
    </main>
  );
}

function QueueView({
  snap,
  busy,
  isDesk,
  act,
  onWalkIn,
}: {
  snap: StaffQueueSnapshot;
  /** An action is in flight or the connection is offline: every action is off. */
  busy: boolean;
  isDesk: boolean;
  act: (path: string, extra?: Record<string, unknown>) => Promise<void>;
  onWalkIn: (s: StaffQueueSnapshot) => void;
}) {
  const by = (status: StaffTokenRow['status']) => snap.tokens.filter((t) => t.status === status);
  const called = by('CALLED')[0] ?? null;
  const waiting = by('WAITING');
  const skipped = by('SKIPPED');
  const done = by('DONE');
  const cancelled = by('CANCELLED');
  const closed = snap.status === 'CLOSED';
  const paused = snap.status === 'PAUSED';
  const undoable = useUndoable(snap.undoable);

  // One place says what each action does and when it's allowed: buttons and shortcuts (D-25).
  const actions = {
    next: !busy && !closed && !paused ? () => act(`/queues/${snap.queueDayId}/next`) : null,
    skip: called && !busy ? () => act(`/tokens/${called.id}/skip`) : null,
    done: called && !busy ? () => act(`/tokens/${called.id}/done`) : null,
    undo:
      isDesk && undoable && !busy
        ? () => act(`/queues/${snap.queueDayId}/undo`, { eventId: undoable.eventId })
        : null,
  };
  useShortcuts({ n: actions.next, s: actions.skip, d: actions.done, u: actions.undo });

  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_1fr]">
      <section className="flex flex-col gap-4">
        <div
          className={`rounded-2xl p-5 ${called ? 'bg-teal-700 text-white' : 'bg-slate-100 text-slate-900'}`}
        >
          <div className="flex items-start justify-between gap-2">
            <p className="text-lg font-medium">Now serving · {snap.doctorName}</p>
            <StatusBadge status={snap.status} />
          </div>
          {called ? (
            <>
              <p className="text-7xl font-bold tabular-nums">{called.tokenNo}</p>
              <p className="text-xl font-semibold">
                {called.patientName}
                {called.isPriority && ' · Priority'}
              </p>
              {called.calledAt && <p>Called at {formatTime(called.calledAt)}</p>}
              <div className="mt-4 grid grid-cols-2 gap-3">
                <Button
                  variant="secondary"
                  disabled={!actions.done}
                  onClick={actions.done ?? undefined}
                  aria-keyshortcuts="D"
                >
                  Done <Kbd>D</Kbd>
                </Button>
                <Button
                  variant="warning"
                  disabled={!actions.skip}
                  onClick={actions.skip ?? undefined}
                  aria-keyshortcuts="S"
                >
                  Skip (no-show) <Kbd>S</Kbd>
                </Button>
              </div>
            </>
          ) : (
            <p className="mt-2 text-xl">
              {waiting.length ? 'Nobody called yet.' : 'No one waiting.'}
            </p>
          )}
        </div>

        <Button
          className="min-h-20 text-2xl"
          disabled={!actions.next}
          onClick={actions.next ?? undefined}
          aria-keyshortcuts="N"
        >
          {paused ? (
            'Paused — resume to call'
          ) : (
            <>
              Call next{waiting.length ? ` (#${waiting[0]!.tokenNo})` : ''} <Kbd>N</Kbd>
            </>
          )}
        </Button>

        <div className="flex flex-wrap gap-3">
          {isDesk && !closed && (
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => act(`/queues/${snap.queueDayId}/${paused ? 'resume' : 'pause'}`)}
            >
              {paused ? 'Resume' : 'Pause'}
            </Button>
          )}
          {isDesk && undoable && (
            <Button
              variant="secondary"
              disabled={!actions.undo}
              onClick={actions.undo ?? undefined}
              aria-keyshortcuts="U"
            >
              Undo: {undoable.label} <Kbd>U</Kbd>
            </Button>
          )}
          {isDesk && !closed && (
            <Button
              variant="danger"
              disabled={busy}
              onClick={() => {
                if (
                  window.confirm(
                    `Close ${snap.doctorName}'s queue for today? Everyone still waiting will be cancelled.`,
                  )
                ) {
                  void act(`/queues/${snap.queueDayId}/close`);
                }
              }}
            >
              Close day
            </Button>
          )}
        </div>

        {isDesk && !closed && (
          <WalkInForm doctorId={snap.doctorId} onAdded={onWalkIn} disabled={busy} />
        )}
      </section>

      <section className="flex flex-col gap-4">
        <TokenList title={`Waiting (${waiting.length})`} tokens={waiting} empty="Nobody waiting." />
        <TokenList
          title={`Skipped (${skipped.length})`}
          tokens={skipped}
          empty="No skipped patients."
          action={
            closed
              ? undefined
              : (t) => (
                  <Button
                    variant="secondary"
                    disabled={busy}
                    onClick={() => act(`/tokens/${t.id}/recall`)}
                  >
                    Recall
                  </Button>
                )
          }
        />
        <TokenList title={`Done (${done.length})`} tokens={done} empty="None yet." />
        {cancelled.length > 0 && (
          <TokenList title={`Cancelled (${cancelled.length})`} tokens={cancelled} empty="" />
        )}
      </section>
    </div>
  );
}

function StatusBadge({ status }: { status: StaffQueueSnapshot['status'] }) {
  const styles = {
    OPEN: 'bg-emerald-100 text-emerald-900',
    PAUSED: 'bg-amber-100 text-amber-900',
    CLOSED: 'bg-slate-300 text-slate-900',
  } as const;
  const label = { OPEN: 'Open', PAUSED: 'Paused', CLOSED: 'Closed' } as const;
  return (
    <span className={`rounded-full px-3 py-1 text-base font-semibold ${styles[status]}`}>
      {label[status]}
    </span>
  );
}

function TokenList({
  title,
  tokens,
  empty,
  action,
}: {
  title: string;
  tokens: StaffTokenRow[];
  empty: string;
  action?: (t: StaffTokenRow) => ReactNode;
}) {
  return (
    <div className="rounded-2xl border border-slate-200 p-4">
      <h2 className="mb-2 text-lg font-semibold">{title}</h2>
      {tokens.length === 0 ? (
        <p className="text-slate-500">{empty}</p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {tokens.map((t) => (
            <li key={t.id} className="flex min-h-12 items-center gap-3 py-2">
              <span className="w-12 text-2xl font-bold tabular-nums">{t.tokenNo}</span>
              <span className="flex-1">
                <span className="font-medium">{t.patientName}</span>
                <span className="block text-base text-slate-500">
                  {[
                    t.phoneMasked || 'no phone',
                    t.source === 'WALKIN' ? 'walk-in' : 'QR',
                    `joined ${formatTime(t.createdAt)}`,
                  ].join(' · ')}
                </span>
              </span>
              {t.isPriority && (
                <span className="rounded-full bg-rose-100 px-2 py-0.5 text-base font-semibold text-rose-900">
                  Priority
                </span>
              )}
              {t.recalledAt && t.status === 'WAITING' && (
                <span className="rounded-full bg-sky-100 px-2 py-0.5 text-base font-semibold text-sky-900">
                  Recalled
                </span>
              )}
              {action?.(t)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The undo offer, hidden once its 30 s window passes (the server re-checks anyway). */
function useUndoable(undoable: StaffQueueSnapshot['undoable']) {
  const [expired, setExpired] = useState<string | null>(null);
  useEffect(() => {
    if (!undoable) return;
    const ms = new Date(undoable.expiresAt).getTime() - Date.now();
    const t = setTimeout(() => setExpired(undoable.eventId), Math.max(0, ms));
    return () => clearTimeout(t);
  }, [undoable]);
  return undoable && expired !== undoable.eventId ? undoable : null;
}

/** Small key hint inside a button. */
function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="ml-1 rounded border border-current/40 px-1.5 font-mono text-base opacity-80">
      {children}
    </kbd>
  );
}

/**
 * Single-key shortcuts (D-25). A key runs its action only when the action is allowed right now
 * (null = its button is hidden or disabled). Ignored while typing in a field, with Ctrl/Alt/Cmd,
 * and on key repeat. Either case.
 */
function useShortcuts(map: Record<string, (() => unknown) | null>) {
  const onKey = useEffectEvent((e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    const target = e.target instanceof Element ? e.target : null;
    if (
      target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')
    ) {
      return;
    }
    const run = map[e.key.toLowerCase()];
    if (!run) return;
    e.preventDefault();
    void run();
  });
  useEffect(() => {
    const handler = (e: KeyboardEvent) => onKey(e);
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);
}
