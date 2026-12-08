/**
 * Socket.IO server (ARCHITECTURE "Real-time"). Server → client only: clients send nothing but
 * `join` / `leave` (rule 1 in docs/ARCHITECTURE.md). Queue changes go through REST, then `broadcast.ts`.
 *
 * Staff identity is read once, at the handshake (D-19): a socket ticket in `auth.ticket` (D-21),
 * or else the session cookie (same-site setups such as localhost).
 */
import type { Server as HttpServer } from 'node:http';
import type { ClientToServerEvents, ServerToClientEvents } from '@clinicq/shared';
import { createAdapter } from '@socket.io/redis-adapter';
import { Server } from 'socket.io';
import { env } from '../config/env';
import { verifySocketTicket, verifyStaffToken } from '../lib/jwt';
import { logger } from '../lib/logger';
import { closeRedis, createRedis, type Redis } from '../lib/redis';
import type { StaffContext } from '../middleware/scopeClinic';
import { registerRoomHandlers } from './rooms';

export interface SocketData {
  /** Set when the handshake carried a valid socket ticket or staff session cookie. */
  staff: StaffContext | null;
}

export type RealtimeServer = Server<
  ClientToServerEvents,
  ServerToClientEvents,
  Record<string, never>,
  SocketData
>;

let current: RealtimeServer | null = null;

/** The running server, or null (Supertest-only tests have none: broadcasts are skipped). */
export function getRealtime(): RealtimeServer | null {
  return current;
}

/** Value of one cookie from a raw `Cookie` header. */
export function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() !== name) continue;
    const value = part.slice(eq + 1).trim();
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }
  return undefined;
}

export interface RedisAdapterHandle {
  /** Resolves once both pub/sub connections are up (tests wait on it; the server doesn't). */
  ready: Promise<void>;
  close(): Promise<void>;
}

const whenReady = (client: Redis) =>
  client.isReady ? Promise.resolve() : new Promise<void>((r) => client.once('ready', () => r()));

/**
 * Share rooms across instances through Redis pub/sub (4.6, D-39): an emit on one instance
 * reaches sockets on all of them. Joins stay local; nothing else changes.
 */
export function attachRedisAdapter(io: RealtimeServer, url: string): RedisAdapterHandle {
  const pub = createRedis(url, 'socket-pub');
  const sub = createRedis(url, 'socket-sub');
  io.adapter(createAdapter(pub, sub, { key: 'cq:io' }));
  return {
    ready: Promise.all([whenReady(pub), whenReady(sub)]).then(() => undefined),
    async close() {
      await Promise.all([closeRedis(pub), closeRedis(sub)]);
    },
  };
}

/** Socket.IO heartbeat (D-22): ping every 10 s, a socket silent for 5 s more is dead. */
export const HEARTBEAT = { intervalMs: 10_000, timeoutMs: 5_000 } as const;

/** Attach Socket.IO to the HTTP server and make it the one `broadcast.ts` emits on. */
export function attachRealtime(
  httpServer: HttpServer,
  { redisUrl }: { redisUrl?: string } = {},
): RealtimeServer & { redisAdapter?: RedisAdapterHandle } {
  const io: RealtimeServer & { redisAdapter?: RedisAdapterHandle } = new Server(httpServer, {
    cors: { origin: env.WEB_ORIGIN, credentials: true },
    // D-22: a silent drop (Wi-Fi gone, no TCP close) is noticed within ~15 s, not the
    // default 45 s, so the page shows "Reconnecting…" instead of stale numbers.
    pingInterval: HEARTBEAT.intervalMs,
    pingTimeout: HEARTBEAT.timeoutMs,
  });
  if (redisUrl) io.redisAdapter = attachRedisAdapter(io, redisUrl);

  io.use(async (socket, next) => {
    const auth: unknown = socket.handshake.auth;
    const ticket =
      auth && typeof auth === 'object' && 'ticket' in auth && typeof auth.ticket === 'string'
        ? auth.ticket
        : undefined;
    const claims = ticket
      ? await verifySocketTicket(ticket)
      : await verifyStaffToken(readCookie(socket.handshake.headers.cookie, env.COOKIE_NAME));
    socket.data.staff = claims
      ? { id: claims.sub, clinicId: claims.clinicId, role: claims.role, doctorId: claims.doctorId }
      : null;
    next();
  });

  io.on('connection', (socket) => {
    logger.debug({ id: socket.id, staff: socket.data.staff?.id ?? null }, 'socket connected');
    registerRoomHandlers(socket);
  });

  current = io;
  return io;
}
