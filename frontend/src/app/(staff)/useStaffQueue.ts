'use client';

import type { AuthResponse, StaffDoctor, StaffProfile, StaffQueueSnapshot } from '@clinicq/shared';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { useQueueRoom } from '@/lib/socket';
import {
  actionLabel,
  applyPending,
  makeAction,
  OUTBOX_MAX,
  OUTBOX_PATH,
  type OutboxKind,
  replay,
  type ReplayResult,
} from './outbox';
import { loadOutbox, removeActions, saveAction, type StoredAction } from './outboxStore';

export type Toast = { text: string; tone: 'info' | 'error' } | null;

/** Why queued offline actions were dropped, for the panel's notice (D-50). */
export type OutboxNotice = {
  reason: Exclude<Extract<ReplayResult, { ok: false }>['reason'], 'network' | 'unauthorized'>;
  labels: string[];
  message?: string;
} | null;

// Outside components: the React Compiler lint treats these as impure in render scope.
const nowMs = () => Date.now();
const newId = () => crypto.randomUUID();

/**
 * Staff side of one doctor's queue, shared by the reception panel and the doctor view.
 * Snapshots from the socket's staff room, from action responses and from 409s all go through
 * `apply`, which never steps back to an older version. `act` sends `expectedVersion`; on 409
 * STALE_STATE the server's fresh snapshot is applied and a toast explains why nothing happened.
 * Offline (D-22) blocks every action except Call next / Done / Skip, which wait in an outbox
 * and are sent in order on reconnect (`queueAction`, D-50); `snap` is the server's state plus
 * those unsent actions. A DOCTOR only ever sees their own doctor.
 *
 * `rememberKey`: keep the chosen doctor in localStorage (a tablet shared in a consultation room).
 */
export function useStaffQueue({ rememberKey }: { rememberKey?: string } = {}) {
  const router = useRouter();
  const [staff, setStaff] = useState<StaffProfile | null>(null);
  const [doctors, setDoctors] = useState<StaffDoctor[]>([]);
  const [doctorId, setDoctorId] = useState<string | null>(null);
  const [snap, setSnap] = useState<StaffQueueSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [outbox, setOutbox] = useState<StoredAction[]>([]);
  const [sending, setSending] = useState(false);
  const [outboxNotice, setOutboxNotice] = useState<OutboxNotice>(null);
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
        const remembered = rememberKey ? localStorage.getItem(rememberKey) : null;
        const queued = await loadOutbox(me.id).catch(() => []);
        if (cancelled) return;
        setStaff(me);
        setOutbox(queued);
        setDoctors(active);
        setDoctorId(
          me.doctorId ?? active.find((d) => d.id === remembered)?.id ?? active[0]?.id ?? null,
        );
      } catch (err) {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) router.replace('/login');
        else setLoadError(err instanceof ApiError ? err.message : 'Could not load the queue.');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [router, rememberKey]);

  const selectDoctor = useCallback(
    (id: string) => {
      setSnap(null);
      setDoctorId(id);
      if (rememberKey) localStorage.setItem(rememberKey, id);
    },
    [rememberKey],
  );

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

  // Actions waiting for this queue, and the queue as the screen shows it (D-50).
  const pending = useMemo(
    () => (snap ? outbox.filter((a) => a.queueDayId === snap.queueDayId) : []),
    [outbox, snap],
  );
  const shown = useMemo(() => (snap ? applyPending(snap, pending) : null), [snap, pending]);

  /** Put a Call next / Done / Skip in the outbox, predicted on the queue as shown. */
  async function enqueue(kind: OutboxKind) {
    if (!shown || !staff) return;
    if (pending.length >= OUTBOX_MAX) {
      showToast(
        `${OUTBOX_MAX} actions are already waiting to be sent. Wait for the connection.`,
        'error',
      );
      return;
    }
    const action = makeAction(shown, kind, nowMs(), newId());
    if (!action) return;
    const stored: StoredAction = { ...action, staffId: staff.id };
    setOutbox((prev) => [...prev, stored]);
    await saveAction(stored).catch(() => undefined);
  }

  const dropFromOutbox = useCallback((ids: string[]) => {
    setOutbox((prev) => prev.filter((a) => !ids.includes(a.id)));
    void removeActions(ids).catch(() => undefined);
  }, []);

  /** Send the waiting actions in order; stop at the first surprise and say what wasn't sent. */
  const sendOutbox = useEffectEvent(async () => {
    if (sending || pending.length === 0) return;
    setSending(true);
    const res = await replay(
      pending,
      (a) =>
        api<StaffQueueSnapshot>(OUTBOX_PATH[a.kind](a), {
          method: 'POST',
          body: { expectedVersion: a.expectedVersion },
        }),
      {
        now: nowMs(),
        onSent: (a, s) => {
          dropFromOutbox([a.id]);
          apply(s);
        },
      },
    );
    if (!res.ok) {
      if (res.reason === 'unauthorized') {
        router.replace('/login');
      } else if (res.reason !== 'network') {
        dropFromOutbox(res.unsent.map((a) => a.id));
        setOutboxNotice({
          reason: res.reason,
          labels: res.unsent.map(actionLabel),
          message: res.message,
        });
        if (res.fresh) apply(res.fresh);
        else if (doctorRef.current) void loadToday(doctorRef.current);
      }
    }
    setSending(false);
  });

  // Back online with actions waiting: send them, a moment after the reconnect's resync.
  const connected = connectionState === 'connected';
  useEffect(() => {
    if (!connected || pending.length === 0) return;
    const t = setTimeout(() => void sendOutbox(), 300);
    return () => clearTimeout(t);
  }, [connected, pending.length]);

  /**
   * Call next / Done / Skip. Offline, or with earlier actions still waiting, it goes to the
   * outbox (D-50); online it is sent at once, and a network failure moves it to the outbox.
   */
  async function queueAction(kind: OutboxKind) {
    if (!shown || busy || sending) return;
    if (offline || pending.length > 0) return enqueue(kind);
    const action = makeAction(shown, kind, nowMs(), newId());
    if (!action) return;
    await act(OUTBOX_PATH[kind](action), {}, kind);
  }

  /**
   * POST a queue action with the version we last saw. One at a time (buttons disabled).
   * `offlineKind`: on a network failure, queue it instead (Call next / Done / Skip only).
   */
  async function act(path: string, extra: Record<string, unknown> = {}, offlineKind?: OutboxKind) {
    if (!snap || busy || sending || offline || pending.length > 0) return;
    setBusy(true);
    try {
      apply(
        await api<StaffQueueSnapshot>(path, {
          method: 'POST',
          body: { expectedVersion: snap.version, ...extra },
        }),
      );
    } catch (err) {
      if (offlineKind && err instanceof ApiError && err.code === 'NETWORK_ERROR') {
        await enqueue(offlineKind);
      } else if (err instanceof ApiError && err.code === 'STALE_STATE') {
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

  return {
    staff,
    doctors,
    doctorId,
    selectDoctor,
    /** The server's queue plus the actions not sent yet (D-50). */
    snap: shown,
    apply,
    busy: busy || sending,
    offline,
    /** Call next / Done / Skip waiting to be sent, oldest first. */
    pending,
    pendingLabels: pending.map(actionLabel),
    sending,
    outboxNotice,
    dismissOutboxNotice: () => setOutboxNotice(null),
    queueAction,
    connectionState,
    joinError,
    toast,
    loadError,
    act,
    logout,
  };
}
