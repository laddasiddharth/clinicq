'use client';

import type { StaffQueueSnapshot, StaffTokenRow } from '@clinicq/shared';
import { ConnectionBanner } from '@/components/ConnectionBanner';
import { Alert, Button } from '@/components/ui';
import { formatTime } from '@/lib/format';
import { OutboxBar } from '../OutboxBar';
import { StaffLinks } from '../StaffLinks';
import { useShortcuts } from '../useShortcuts';
import { useStaffQueue } from '../useStaffQueue';

/**
 * Doctor view (D-28): who is in the room, who is next, and one big Next button —
 * the same call-next endpoint as the panel (current patient → DONE, next → CALLED). Skip, Undo,
 * Pause and walk-ins stay on the reception panel. A DOCTOR sees only their own queue; desk roles
 * pick a doctor, remembered on this device.
 */
export function DoctorView() {
  const q = useStaffQueue({ rememberKey: 'clinicq.doctorView.doctorId' });
  const { staff, doctors, doctorId, snap, busy, toast } = q;

  if (q.loadError) {
    return (
      <main className="p-6">
        <Alert>{q.loadError}</Alert>
      </main>
    );
  }
  if (!staff) return <main className="p-6 text-slate-500">Loading…</main>;

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-4 p-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm font-semibold uppercase tracking-wide text-teal-700">
            {staff.clinicName}
          </p>
          <h1 className="text-2xl font-bold">{snap?.doctorName ?? 'Doctor view'}</h1>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <StaffLinks role={staff.role} page="doctor" />
          <span className="text-slate-600">{staff.name}</span>
          <Button variant="secondary" onClick={q.logout}>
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
              onClick={() => q.selectDoctor(d.id)}
              className="min-h-12 rounded-xl border border-slate-300 px-4 font-semibold aria-[current=page]:border-teal-700 aria-[current=page]:bg-teal-700 aria-[current=page]:text-white"
            >
              {d.name}
            </button>
          ))}
        </nav>
      )}

      {doctors.length === 0 && (
        <Alert tone="info">
          {staff.role === 'DOCTOR'
            ? 'Your doctor profile is not active. Ask the clinic owner.'
            : 'No active doctors in this clinic.'}
        </Alert>
      )}

      {q.joinError && q.joinError !== 'UNAUTHORIZED' && (
        <Alert>
          Live updates are not available for this queue ({q.joinError}). Reload the page.
        </Alert>
      )}

      <ConnectionBanner
        state={q.connectionState}
        reconnectingNote="Live updates paused. The list will catch up."
        offlineNote="No connection. Next still works and is sent when it is back."
      />

      <OutboxBar
        labels={q.pendingLabels}
        sending={q.sending}
        notice={q.outboxNotice}
        onDismiss={q.dismissOutboxNotice}
      />

      {toast && (
        <div className="fixed inset-x-0 bottom-4 z-10 mx-auto w-fit max-w-[90vw]">
          <Alert tone={toast.tone}>{toast.text}</Alert>
        </div>
      )}

      {doctorId && !snap && <p className="text-slate-500">Loading queue…</p>}

      {snap && (
        <Room snap={snap} blocked={busy} busy={busy} callNext={() => q.queueAction('next')} />
      )}
    </main>
  );
}

function Room({
  snap,
  blocked,
  busy,
  callNext: send,
}: {
  snap: StaffQueueSnapshot;
  /** An action is in flight. Offline, Next goes to the outbox (D-50). */
  blocked: boolean;
  busy: boolean;
  callNext: () => Promise<void>;
}) {
  const current = snap.tokens.find((t) => t.status === 'CALLED') ?? null;
  // Tokens come in call order (D-02), so the first WAITING one is next.
  const waiting = snap.tokens.filter((t) => t.status === 'WAITING');
  const next = waiting[0] ?? null;
  const paused = snap.status === 'PAUSED';
  const closed = snap.status === 'CLOSED';
  // Nobody in the room and nobody waiting: Next would change nothing (D-16).
  const idle = !current && !next;

  const callNext = !blocked && !paused && !closed && !idle ? send : null;
  useShortcuts({ n: callNext });

  const label = busy
    ? 'Calling…'
    : closed
      ? 'Queue closed for today'
      : paused
        ? 'Paused by reception'
        : idle
          ? 'No one waiting'
          : !next
            ? 'Finish — no one waiting'
            : current
              ? 'Next patient'
              : 'Call first patient';

  return (
    <>
      <section
        aria-label="In the room"
        className={`rounded-3xl p-6 ${current ? 'bg-teal-700 text-white' : 'bg-slate-100 text-slate-900'}`}
      >
        <p className="text-lg font-medium uppercase tracking-wide opacity-90">Now seeing</p>
        {current ? (
          <>
            <p className="text-8xl font-black leading-tight tabular-nums">{current.tokenNo}</p>
            <PatientLine token={current} large />
            {current.calledAt && <p className="mt-1">Called at {formatTime(current.calledAt)}</p>}
          </>
        ) : (
          <p className="mt-2 text-2xl">Nobody in the room.</p>
        )}
      </section>

      <section aria-label="Next patient" className="rounded-3xl border border-slate-200 p-6">
        <div className="flex items-baseline justify-between gap-3">
          <p className="text-lg font-medium uppercase tracking-wide text-slate-600">Next</p>
          <p className="text-slate-600">{waiting.length} waiting</p>
        </div>
        {next ? (
          <div className="flex items-baseline gap-4">
            <span className="text-5xl font-bold tabular-nums">{next.tokenNo}</span>
            <PatientLine token={next} />
          </div>
        ) : (
          <p className="mt-1 text-xl text-slate-500">No one waiting.</p>
        )}
      </section>

      {(paused || closed) && (
        <Alert tone="info">
          {paused
            ? 'Reception has paused this queue. Next works again once they resume it.'
            : 'This queue is closed for today.'}
        </Alert>
      )}

      <Button
        className="min-h-28 text-3xl"
        disabled={!callNext}
        onClick={callNext ?? undefined}
        aria-keyshortcuts="N"
      >
        {label}
      </Button>
    </>
  );
}

function PatientLine({ token, large = false }: { token: StaffTokenRow; large?: boolean }) {
  return (
    <p className={large ? 'text-3xl font-semibold' : 'text-2xl font-semibold'}>
      {token.patientName}
      {token.isPriority && (
        <span className="ml-3 rounded-full bg-rose-100 px-3 py-0.5 align-middle text-base font-semibold text-rose-900">
          Priority
        </span>
      )}
      {token.recalledAt && token.status === 'WAITING' && (
        <span className="ml-3 rounded-full bg-sky-100 px-3 py-0.5 align-middle text-base font-semibold text-sky-900">
          Recalled
        </span>
      )}
    </p>
  );
}
