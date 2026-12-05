import type { PublicDisplayResponse } from '@clinicq/shared';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { api, ApiError } from '@/lib/api';
import { Display } from './Display';

export const metadata: Metadata = { title: 'Waiting room' };

async function DisplayContent({
  params,
}: {
  params: PageProps<'/display/[clinicSlug]'>['params'];
}) {
  const { clinicSlug } = await params;
  let initial: PublicDisplayResponse;
  try {
    initial = await api<PublicDisplayResponse>(
      `/public/clinics/${encodeURIComponent(clinicSlug)}/display`,
    );
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) notFound();
    return (
      <>
        <meta httpEquiv="refresh" content="60" />
        <p className="p-10 text-3xl">Could not load the display. It will retry in a minute.</p>
      </>
    );
  }
  return <Display initial={initial} />;
}

/** Waiting-room TV (F7). Public data only: token numbers and counts (CLAUDE.md rule 7). */
export default function DisplayPage({ params }: PageProps<'/display/[clinicSlug]'>) {
  return (
    <main className="flex min-h-screen flex-1 flex-col bg-slate-950 text-white">
      <Suspense fallback={<p className="p-10 text-3xl text-slate-400">Loading…</p>}>
        <DisplayContent params={params} />
      </Suspense>
    </main>
  );
}
