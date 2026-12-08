import type { ApiErrorBody } from '@clinicq/shared';

/** Error thrown for any non-2xx response; `code` matches the backend's error codes. */
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/**
 * Browser calls go through the Next.js rewrite (`/api/*`) so cookies stay first-party.
 * Server components can't use a relative URL, so they call the backend directly.
 */
function baseUrl() {
  if (typeof window !== 'undefined') return '/api';
  return process.env.API_ORIGIN ?? 'http://localhost:4000';
}

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

export async function api<T>(
  path: string,
  options: { method?: Method; body?: unknown; headers?: HeadersInit; signal?: AbortSignal } = {},
): Promise<T> {
  const { method = 'GET', body, headers, signal } = options;
  let res: Response;
  try {
    res = await fetch(`${baseUrl()}${path}`, {
      method,
      credentials: 'include',
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Could not reach the server. Check your internet.');
  }

  if (res.status === 204) return undefined as T;
  const data: unknown = await res.json().catch(() => null);

  if (!res.ok) {
    const err = (data as ApiErrorBody | null)?.error;
    // A 5xx without our error body came from the /api proxy or the host, not the backend: the
    // backend is down or asleep. Same as no network (the panel's outbox keeps the action, D-50).
    if (!err && res.status >= 500) {
      throw new ApiError(
        res.status,
        'NETWORK_ERROR',
        'Could not reach the server. Check your internet.',
      );
    }
    throw new ApiError(
      res.status,
      err?.code ?? 'INTERNAL',
      err?.message ?? `Request failed (${res.status})`,
      err?.details,
    );
  }
  return data as T;
}
