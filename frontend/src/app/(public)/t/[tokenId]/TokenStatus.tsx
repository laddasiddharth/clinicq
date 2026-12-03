'use client';

import type { TokenView } from '@clinicq/shared';
import Link from 'next/link';
import { useState } from 'react';
import { Alert, Button } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { formatTime, formatWait, people } from '@/lib/format';

const STATUS_LABEL: Record<TokenView['status'], string> = {
  WAITING: 'Waiting',
  CALLED: 'Your turn',
  DONE: 'Done',
  SKIPPED: 'Missed',
  CANCELLED: 'Cancelled',
};

/**
 * The live part of the token page. Phase 1: a Refresh button. Phase 2 adds the socket here.
 * Tip for the patient: keep this page open, or bookmark it, to come back to it.
 */
export function TokenStatus({ initial }: { initial: TokenView }) {
  const [token, setToken] = useState(initial);
  const [updatedAt, setUpdatedAt] = useState(() => new Date().toISOString());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function refresh() {
    setLoading(true);
    setError(null);
    try {
      setToken(await api<TokenView>(`/public/tokens/${token.id}`));
      setUpdatedAt(new Date().toISOString());
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not refresh. Try again.');
    } finally {
      setLoading(false);
    }
  }

  const yourTurn = token.status === 'CALLED';
  const waiting = token.status === 'WAITING';

  return (
    <div className="flex flex-col gap-5">
      <header>
        <p className="text-slate-600">
          {token.clinic.name} · {token.doctor.name}
        </p>
        <p className="text-slate-600">{token.patientName}</p>
      </header>

      <section
        aria-label="Your token"
        className={`flex flex-col items-center gap-1 rounded-2xl p-6 text-center ${
          yourTurn ? 'bg-teal-700 text-white' : 'bg-slate-100'
        }`}
      >
        <p className="text-lg font-medium">Your token</p>
        <p className="text-8xl font-bold leading-none tabular-nums">{token.tokenNo}</p>
        <p className="mt-2 text-lg font-semibold">
          {STATUS_LABEL[token.status]}
          {token.isPriority && ' · Priority'}
        </p>
      </section>

      {token.message && (
        <p
          role="status"
          className={`rounded-xl p-4 text-center text-xl font-semibold ${
            yourTurn ? 'bg-teal-50 text-teal-900' : 'bg-amber-50 text-amber-900'
          }`}
        >
          {token.message}
        </p>
      )}

      {waiting && (
        <dl className="grid grid-cols-2 gap-3">
          <div className="rounded-xl border border-slate-200 p-4">
            <dt className="text-slate-600">Now serving</dt>
            <dd className="text-3xl font-bold tabular-nums">{token.queue.currentTokenNo ?? '—'}</dd>
          </div>
          <div className="rounded-xl border border-slate-200 p-4">
            <dt className="text-slate-600">Ahead of you</dt>
            <dd className="text-3xl font-bold tabular-nums">{token.peopleAhead}</dd>
          </div>
          {token.estimate && (
            <div className="col-span-2 rounded-xl border border-slate-200 p-4">
              <dt className="text-slate-600">Estimated wait</dt>
              <dd className="text-3xl font-bold">{formatWait(token.estimate)}</dd>
              <dd className="mt-1 text-base text-slate-500">
                About {token.estimate.avgConsultMinutes} min per patient ·{' '}
                {people(token.peopleAhead)} ahead
              </dd>
            </div>
          )}
        </dl>
      )}

      {error && <Alert>{error}</Alert>}

      <Button onClick={refresh} disabled={loading}>
        {loading ? 'Refreshing…' : 'Refresh'}
      </Button>
      <p className="text-center text-base text-slate-500" suppressHydrationWarning>
        Updated {formatTime(updatedAt)}. Keep this page open to check your place.
      </p>
      <Link href={`/c/${token.clinic.slug}`} className="text-center text-teal-800 underline">
        Back to {token.clinic.name}
      </Link>
    </div>
  );
}
