/**
 * Lists every route of the Express app by walking its router stack, so tests that must cover
 * "every staff route" (Phase 4.3) pick up new routes without being edited.
 *
 * Relies on Express 5 / router 2 internals: `app.router.stack`, each layer's `rawPath`, a mounted
 * router's own `stack`, and `layer.route.{path,methods,stack}`. If an upgrade changes them, the
 * sanity check in isolation.test.ts (known routes must be found) fails loudly.
 */
import type { Express, RequestHandler } from 'express';
import { requireAuth } from '../src/middleware/auth';

export interface AppRoute {
  method: string;
  /** Full path pattern, e.g. `/queues/:queueDayId/next`. */
  path: string;
  /** Behind `requireAuth` (router-level or on the route itself). */
  staff: boolean;
}

interface RawLayer {
  rawPath?: unknown;
  handle?: unknown;
  route?: { path: unknown; methods: Record<string, boolean>; stack: RawLayer[] };
}

function joinPath(prefix: string, path: string) {
  const joined = `${prefix.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
  return joined.length > 1 ? joined.replace(/\/+$/, '') : joined;
}

function subStack(layer: RawLayer): RawLayer[] | null {
  const handle = layer.handle as { stack?: unknown } | undefined;
  return handle && Array.isArray(handle.stack) ? (handle.stack as RawLayer[]) : null;
}

function walk(stack: RawLayer[], prefix: string, authed: boolean, out: AppRoute[]) {
  let auth = authed;
  for (const layer of stack) {
    if (layer.route) {
      const path = String(layer.route.path);
      const routeAuth = auth || layer.route.stack.some((l) => l.handle === requireAuth);
      for (const [method, on] of Object.entries(layer.route.methods)) {
        if (on && method !== '_all') {
          out.push({ method, path: joinPath(prefix, path), staff: routeAuth });
        }
      }
      continue;
    }
    if (layer.handle === (requireAuth as RequestHandler)) {
      auth = true; // router.use(requireAuth): every later layer in this router is staff-only
      continue;
    }
    const nested = subStack(layer);
    if (nested) {
      const mount = typeof layer.rawPath === 'string' ? layer.rawPath : '/';
      walk(nested, joinPath(prefix, mount), auth, out);
    }
  }
}

export function listRoutes(app: Express): AppRoute[] {
  // reason: `app.router` is Express 5's lazily-created base router; not in @types/express
  const root = (app as unknown as { router: { stack: RawLayer[] } }).router;
  const out: AppRoute[] = [];
  walk(root.stack, '/', false, out);
  return out;
}
