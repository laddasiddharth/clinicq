/**
 * Optional Redis (Phase 4.6, D-39). Off unless REDIS_URL is set: one process, memory stores.
 * On: the Socket.IO adapter and the rate-limit store share it across instances.
 * Upstash works through its TCP URL (`rediss://…`); its REST client cannot do pub/sub.
 */
import { createClient } from 'redis';
import { env } from '../config/env';
import { logger } from './logger';

const newClient = (url: string, failFast: boolean) =>
  createClient({ url, disableOfflineQueue: failFast });
export type Redis = ReturnType<typeof newClient>;

/** A short, URL-free description (a refused connection has an empty message, only a code). */
export function redisErrorText(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const code = (err as { code?: unknown }).code;
  return err.message || (typeof code === 'string' ? code : err.name);
}

/**
 * A client that is already connecting. Errors are logged once per outage (node-redis
 * reconnects by itself), never with the URL. `failFast`: while disconnected, commands fail at
 * once instead of waiting in a queue — a request must never hang on a dead Redis (D-39).
 */
export function createRedis(
  url: string,
  name: string,
  { failFast = false }: { failFast?: boolean } = {},
): Redis {
  const client = newClient(url, failFast);
  let down = false;
  client.on('error', (err: unknown) => {
    if (down) return;
    down = true;
    logger.warn({ redis: name, err: redisErrorText(err) }, 'redis error');
  });
  client.on('ready', () => {
    if (down) logger.info({ redis: name }, 'redis reconnected');
    down = false;
  });
  client.connect().catch(() => {
    // Reported through 'error'; node-redis keeps retrying.
  });
  return client;
}

/** Clients that connected once, or whose first connection already timed out: never wait again. */
const settled = new WeakSet<Redis>();

/**
 * For fail-fast clients: a command sent while the *first* connection is still opening (boot)
 * waits up to `ms`. After that — an outage, or a Redis that never came up — it fails at once.
 */
export function readyWithin(client: Redis, ms: number): Promise<void> {
  if (client.isReady) {
    settled.add(client);
    return Promise.resolve();
  }
  if (settled.has(client)) return Promise.reject(new Error('redis not ready'));
  return new Promise((resolve, reject) => {
    const onReady = () => {
      clearTimeout(timer);
      settled.add(client);
      resolve();
    };
    const timer = setTimeout(() => {
      client.off('ready', onReady);
      settled.add(client);
      reject(new Error('redis not ready'));
    }, ms);
    client.once('ready', onReady);
  });
}

let shared: Redis | null | undefined;

/** The process-wide command client (rate limits), or null without REDIS_URL. */
export function getRedis(): Redis | null {
  if (shared === undefined)
    shared = env.REDIS_URL ? createRedis(env.REDIS_URL, 'commands', { failFast: true }) : null;
  return shared;
}

/** Close a client without waiting on a dead connection. */
export async function closeRedis(client: Redis | null | undefined): Promise<void> {
  if (!client?.isOpen) return;
  await client.quit().catch(() => client.destroy());
}

export async function closeSharedRedis(): Promise<void> {
  await closeRedis(shared);
  shared = undefined;
}
