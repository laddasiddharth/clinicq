'use client';

import type { AuthResponse, StaffDoctor, StaffProfile, StaffQueueSnapshot } from '@clinicq/shared';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { useQueueRoom } from '@/lib/socket';

export type Toast = { text: string; tone: 'info' | 'error' } | null;

/**
 * Staff side of one doctor's queue, shared by the reception panel and the doctor view.
 * Snapshots from the socket's staff room, from action responses and from 409s all go through
 * `apply`, which never steps back to an older version. `act` sends `expectedVersion`; on 409
 * STALE_STATE the server's fresh snapshot is applied and a toast explains why nothing happened.
 * Offline (D-22) blocks every action. A DOCTOR only ever sees their own doctor.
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
        setStaff(me);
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

  return {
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
    logout,
  };
}
