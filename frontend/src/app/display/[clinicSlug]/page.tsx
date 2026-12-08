import type { PublicDisplayResponse } from '@clinicq/shared';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { PatientIntl } from '@/components/PatientIntl';
import { api, ApiError } from '@/lib/api';
import { Display } from './Display';

export const metadata: Metadata = { title: 'Waiting room' };

// The language comes from `?lang=` on the TV's bookmark (proxy.ts sets the cookie, D-47).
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
    const t = await getTranslations('Display');
    return (
      <>
        <meta httpEquiv="refresh" content="60" />
        <p className="p-10 text-3xl">{t('loadError')}</p>
      </>
    );
  }
  return (
    <PatientIntl namespaces={['Display']} switcher={false} className="flex flex-1 flex-col">
      <Display initial={initial} />
    </PatientIntl>
  );
}

/** Waiting-room TV (F7). Public data only: token numbers and counts (rule 7 in docs/ARCHITECTURE.md). */
export default function DisplayPage({ params }: PageProps<'/display/[clinicSlug]'>) {
  return (
    <main className="flex min-h-screen flex-1 flex-col bg-slate-950 text-white">
      <Suspense fallback={<div className="flex-1" aria-busy="true" />}>
        <DisplayContent params={params} />
      </Suspense>
    </main>
  );
}
