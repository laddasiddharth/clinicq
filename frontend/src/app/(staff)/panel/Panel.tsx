'use client';

import type { StaffQueueSnapshot, StaffTokenRow } from '@clinicq/shared';
import { type ReactNode, useEffect, useState } from 'react';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ConnectionBanner } from '@/components/ConnectionBanner';
import { Alert, Button } from '@/components/ui';
import { formatTime } from '@/lib/format';
import { OutboxBar } from '../OutboxBar';
import type { OutboxKind } from '../outbox';
import { StaffLinks } from '../StaffLinks';
import { useShortcuts } from '../useShortcuts';
import { useStaffQueue } from '../useStaffQueue';
import { WalkInForm } from './WalkInForm';

/**
 * Reception panel (F4/F5/F6). Live through the queue's staff room; the queue state,
 * versioning and 409 handling live in `useStaffQueue` (shared with the doctor view).
 * Offline (D-22): Call next / Done / Skip go to an outbox and are sent on reconnect (D-50);
 * every other action is off. Shortcuts N/S/D/U mirror the buttons (D-25).
 */
export function Panel() {
  const {
    staff,
    doctors,
    doctorId,
    selectDoctor,
    snap,
    apply,
    busy,
    offline,
    connectionState,
    joinError,
    toast,
    loadError,
    act,
    queueAction,
    pending,
    pendingLabels,
    sending,
    outboxNotice,
    dismissOutboxNotice,
    logout,
  } = useStaffQueue();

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
          <h1 className="text-2xl font-bold">{isDesk ? 'Reception panel' : 'Queue'}</h1>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <StaffLinks role={staff.role} page="panel" />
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
              onClick={() => selectDoctor(d.id)}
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
        offlineNote="No connection. Call next, Done and Skip still work and are sent when it is back; everything else waits."
      />

      <OutboxBar
        labels={pendingLabels}
        sending={sending}
        notice={outboxNotice}
        onDismiss={dismissOutboxNotice}
      />

      {toast && (
        <div className="fixed inset-x-0 bottom-4 z-10 mx-auto w-fit max-w-[90vw]">
          <Alert tone={toast.tone}>{toast.text}</Alert>
        </div>
      )}

      {doctorId && !snap && <p className="text-slate-500">Loading queue…</p>}

      {snap && (
        <QueueView
          snap={snap}
          busy={busy}
          locked={offline || pending.length > 0}
          isDesk={isDesk}
          act={act}
          queueAction={queueAction}
          onWalkIn={apply}
        />
      )}
    </main>
  );
}

function QueueView({
  snap,
  busy,
  locked,
  isDesk,
  act,
  queueAction,
  onWalkIn,
}: {
  snap: StaffQueueSnapshot;
  /** An action is in flight: every action is off. */
  busy: boolean;
  /** Offline, or offline actions not sent yet: only Call next / Done / Skip (outbox, D-50). */
  locked: boolean;
  isDesk: boolean;
  act: (path: string, extra?: Record<string, unknown>) => Promise<void>;
  queueAction: (kind: OutboxKind) => Promise<void>;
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
  // Close day asks first. The queue is fixed when asked, so the answer can't land on another one.
  const [closeAsk, setCloseAsk] = useState<{ queueDayId: string; doctorName: string } | null>(null);
  const askOpen = closeAsk?.queueDayId === snap.queueDayId && isDesk && !closed;

  // One place says what each action does and when it's allowed: buttons and shortcuts (D-25).
  const actions = {
    next: !busy && !closed && !paused ? () => queueAction('next') : null,
    skip: called && !busy ? () => queueAction('skip') : null,
    done: called && !busy ? () => queueAction('done') : null,
    undo:
      isDesk && undoable && !busy && !locked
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
              {waiting.length ? 'Nobody in the room.' : 'No one waiting.'}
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
              disabled={busy || locked}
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
              disabled={busy || locked}
              onClick={() =>
                setCloseAsk({ queueDayId: snap.queueDayId, doctorName: snap.doctorName })
              }
            >
              Close day
            </Button>
          )}
        </div>

        <ConfirmDialog
          open={askOpen}
          title={`Close ${closeAsk?.doctorName ?? snap.doctorName}'s queue for today?`}
          confirmLabel="Close day"
          onCancel={() => setCloseAsk(null)}
          onConfirm={() => {
            const target = closeAsk;
            setCloseAsk(null);
            if (target && !busy && !locked) void act(`/queues/${target.queueDayId}/close`);
          }}
        >
          <p>
            {waiting.length
              ? `Everyone still waiting (${waiting.length}) will be cancelled.`
              : 'Nobody is waiting.'}{' '}
            No more tokens can be taken for today.
          </p>
        </ConfirmDialog>

        {isDesk && !closed && (
          <WalkInForm
            key={snap.doctorId}
            doctorId={snap.doctorId}
            onAdded={onWalkIn}
            disabled={busy || locked}
          />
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
                    disabled={busy || locked}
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
