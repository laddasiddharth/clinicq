'use client';

/**
 * Live queue updates (ARCHITECTURE "Real-time"). Import only from the pages that need them
 * (`/t/*`, `/display/*`, `/panel`, `/doctor`); socket.io-client itself loads lazily on first use.
 *
 * - One socket per tab, created on first use.
 * - Sockets are hints, REST is truth: after every (re)join the page re-fetches (`onResync`).
 * - Snapshots older than what the page already has are dropped (D-20).
 * - Staff sockets prove who they are with a short-lived ticket (D-21), fetched on every
 *   connection attempt, so a reconnect hours later still works.
 */
import type {
  ClientToServerEvents,
  JoinError,
  JoinRequest,
  PublicQueueSnapshot,
  ServerToClientEvents,
  SocketTicketResponse,
  StaffQueueSnapshot,
} from '@clinicq/shared';
import type { Socket } from 'socket.io-client';
import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from 'react';
import { api } from './api';

type AppSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

/** `reconnecting` = dropped, retrying; `offline` = down ≥ 10 s or no network (D-22). */
export type ConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'offline';

/** How long a dropped connection shows "Reconnecting…" before it counts as offline (D-22). */
export const OFFLINE_AFTER_MS = 10_000;

/**
 * NEXT_PUBLIC_SOCKET_URL, but when it names localhost and the page is opened from another
 * host (a phone on the same Wi-Fi), use the page's host instead — the phone's localhost is
 * the phone.
 */
function socketUrl(): string {
  const configured = process.env.NEXT_PUBLIC_SOCKET_URL ?? 'http://localhost:4000';
  const url = new URL(configured);
  const pageHost = window.location.hostname;
  const isLocal = (h: string) => h === 'localhost' || h === '127.0.0.1';
  if (isLocal(url.hostname) && !isLocal(pageHost)) url.hostname = pageHost;
  return url.origin;
}

// ── connection state (module-level store, read with useSyncExternalStore) ──

let state: ConnectionState = 'connecting';
const listeners = new Set<() => void>();
let offlineTimer: ReturnType<typeof setTimeout> | undefined;

function setState(next: ConnectionState) {
  if (next === state) return;
  state = next;
  for (const l of listeners) l();
}

function markDown() {
  if (!navigator.onLine) {
    clearTimeout(offlineTimer);
    offlineTimer = undefined;
    setState('offline');
    return;
  }
  if (state === 'offline' || offlineTimer !== undefined) return; // already counting down
  if (state === 'connected') setState('reconnecting');
  offlineTimer = setTimeout(() => {
    offlineTimer = undefined;
    setState('offline');
  }, OFFLINE_AFTER_MS);
}

function markUp() {
  clearTimeout(offlineTimer);
  offlineTimer = undefined;
  setState('connected');
}

// ── the socket ──

let socketPromise: Promise<AppSocket> | null = null;
/** Set once any staff room is used in this tab; read on every connection attempt. */
let wantStaff = false;
/** Whether the current connection was opened with a staff ticket. */
let connectedAsStaff = false;

async function createSocket(): Promise<AppSocket> {
  const { io } = await import('socket.io-client');
  const socket: AppSocket = io(socketUrl(), {
    transports: ['websocket', 'polling'],
    withCredentials: true,
    // Called before every connection attempt, including reconnects.
    auth: (cb) => {
      if (!wantStaff) {
        connectedAsStaff = false;
        cb({});
        return;
      }
      api<SocketTicketResponse>('/auth/socket-ticket').then(
        ({ ticket }) => {
          connectedAsStaff = true;
          cb({ ticket });
        },
        () => {
          // Logged out or server down: connect anyway; staff joins will say UNAUTHORIZED.
          connectedAsStaff = false;
          cb({});
        },
      );
    },
  });

  socket.on('connect', markUp);
  socket.on('connect_error', markDown);
  socket.on('disconnect', (reason) => {
    markDown();
    // The server dropped us on purpose; socket.io won't retry by itself.
    if (reason === 'io server disconnect') socket.connect();
  });
  window.addEventListener('offline', markDown);
  window.addEventListener('online', () => {
    // Always start a fresh connection: after a silent drop the old socket can still look
    // connected until its heartbeat times out, and it missed every update meanwhile. The new
    // connection re-joins, and each room re-fetches over REST (`onResync`).
    setState('reconnecting');
    markDown();
    if (socket.connected) socket.disconnect();
    socket.connect();
  });
  return socket;
}

async function getSocket(staff: boolean): Promise<AppSocket> {
  if (staff) wantStaff = true;
  socketPromise ??= createSocket();
  const socket = await socketPromise;
  // First staff room on a socket opened without a ticket: reconnect with one.
  if (staff && socket.connected && !connectedAsStaff) {
    socket.disconnect();
    socket.connect();
  }
  return socket;
}

/** Current connection state of this tab's socket (`connecting` until a room hook starts it). */
export function useConnectionState(): ConnectionState {
  return useSyncExternalStore(
    (onChange) => {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
    () => state,
    () => 'connecting',
  );
}

// ── rooms ──

export type QueueRoomKind = 'queue' | 'staff';
type SnapshotFor<K extends QueueRoomKind> = K extends 'staff'
  ? StaffQueueSnapshot
  : PublicQueueSnapshot;

export interface QueueRoomOptions {
  /** Called after every successful (re)join: re-fetch over REST, the socket may have missed events. */
  onResync?: () => void;
  /** The version the page already shows (e.g. from REST); older snapshots are dropped. */
  version?: number;
}

/**
 * Join a queue's public (`queue`) or staff (`staff`) room and get its snapshots.
 * Pass `queueDayId = null` to stay out of any room.
 */
export function useQueueRoom<K extends QueueRoomKind>(
  queueDayId: string | null,
  kind: K,
  onSnapshot: (snapshot: SnapshotFor<K>) => void,
  options: QueueRoomOptions = {},
): { connectionState: ConnectionState; joinError: JoinError | null } {
  const connectionState = useConnectionState();
  const [joinError, setJoinError] = useState<JoinError | null>(null);
  const lastVersion = useRef(-1);

  const deliver = useEffectEvent((snapshot: SnapshotFor<K>) => {
    if (snapshot.queueDayId !== queueDayId) return;
    const known = Math.max(lastVersion.current, options.version ?? -1);
    if (snapshot.version < known) return;
    lastVersion.current = snapshot.version;
    onSnapshot(snapshot);
  });
  const joined = useEffectEvent((error: JoinError | null) => {
    setJoinError(error);
    if (!error) options.onResync?.();
  });

  useEffect(() => {
    if (!queueDayId) return;
    lastVersion.current = -1;
    let cancelled = false;
    let cleanup: (() => void) | undefined;

    void getSocket(kind === 'staff').then((socket) => {
      if (cancelled) return;
      const req: JoinRequest =
        kind === 'staff' ? { room: 'staff', queueDayId } : { room: 'queue', queueDayId };
      const event = kind === 'staff' ? 'queue:staff-updated' : 'queue:updated';
      // reason: the event name is a union here; both payload types go through `deliver`
      const handler = (snapshot: SnapshotFor<K>) => deliver(snapshot);
      const join = () =>
        socket.emit('join', req, (ack) => {
          if (!cancelled) joined(ack.ok ? null : ack.error);
        });

      socket.on(event, handler as never);
      socket.on('connect', join);
      if (socket.connected) join();

      cleanup = () => {
        socket.off(event, handler as never);
        socket.off('connect', join);
        if (socket.connected) socket.emit('leave', req);
      };
    });

    return () => {
      cancelled = true;
      cleanup?.();
    };
  }, [queueDayId, kind]);

  return { connectionState, joinError };
}

export type TokenCalled = Parameters<ServerToClientEvents['token:called']>[0];

export interface DisplayRoomHandlers {
  /** Any queue of the clinic changed (including a queue created today after the page loaded). */
  onSnapshot: (snapshot: PublicQueueSnapshot) => void;
  /** A token was called: chime + announcement. */
  onCalled: (called: TokenCalled) => void;
  /** After every successful (re)join: re-fetch the display over REST. */
  onResync: () => void;
}

/**
 * Join a clinic's waiting-room display room (by slug) for every doctor's public snapshot and
 * `token:called`. Version ordering is per queue, so the page keeps it (it knows every queue).
 */
export function useDisplayRoom(
  clinicSlug: string | null,
  handlers: DisplayRoomHandlers,
): { connectionState: ConnectionState; joinError: JoinError | null } {
  const connectionState = useConnectionState();
  const [joinError, setJoinError] = useState<JoinError | null>(null);

  const onSnapshot = useEffectEvent((s: PublicQueueSnapshot) => handlers.onSnapshot(s));
  const onCalled = useEffectEvent((c: TokenCalled) => handlers.onCalled(c));
  const joined = useEffectEvent((error: JoinError | null) => {
    setJoinError(error);
    if (!error) handlers.onResync();
  });

  useEffect(() => {
    if (!clinicSlug) return;
    let cancelled = false;
    let cleanup: (() => void) | undefined;

    void getSocket(false).then((socket) => {
      if (cancelled) return;
      const req: JoinRequest = { room: 'display', clinicSlug };
      const snapshot = (s: PublicQueueSnapshot) => onSnapshot(s);
      const called = (c: TokenCalled) => onCalled(c);
      const join = () =>
        socket.emit('join', req, (ack) => {
          if (!cancelled) joined(ack.ok ? null : ack.error);
        });

      socket.on('queue:updated', snapshot);
      socket.on('token:called', called);
      socket.on('connect', join);
      if (socket.connected) join();

      cleanup = () => {
        socket.off('queue:updated', snapshot);
        socket.off('token:called', called);
        socket.off('connect', join);
        if (socket.connected) socket.emit('leave', req);
      };
    });

    return () => {
      cancelled = true;
      cleanup?.();
    };
  }, [clinicSlug]);

  return { connectionState, joinError };
}
