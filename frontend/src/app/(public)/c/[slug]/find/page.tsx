import type { Metadata } from 'next';
import { Suspense } from 'react';
import { PatientShell } from '@/components/ui';
import { FindTokens } from './FindTokens';

export const metadata: Metadata = { title: 'Find my token' };

// Params are request-time, so they're read inside <Suspense> (cacheComponents).
async function FindContent({ params }: { params: PageProps<'/c/[slug]/find'>['params'] }) {
  const { slug } = await params;
  return <FindTokens slug={slug} />;
}

/** "Find my token" (F3 lost link, Phase 3.4): phone → code → today's tokens at this clinic. */
export default function FindTokenPage({ params }: PageProps<'/c/[slug]/find'>) {
  return (
    <PatientShell>
      <header>
        <h1 className="text-3xl font-bold">Find my token</h1>
      </header>
      <Suspense fallback={<p className="text-slate-500">Loading…</p>}>
        <FindContent params={params} />
      </Suspense>
    </PatientShell>
  );
}
