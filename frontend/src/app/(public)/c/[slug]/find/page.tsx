import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { PatientIntl } from '@/components/PatientIntl';
import { LoadingBlock, PatientShell } from '@/components/ui';
import { FindTokens } from './FindTokens';

export const metadata: Metadata = { title: 'Find my token' };

// Params and the language (D-47) are request-time, so they're read inside <Suspense>.
async function FindContent({ params }: { params: PageProps<'/c/[slug]/find'>['params'] }) {
  const { slug } = await params;
  const t = await getTranslations('Find');
  return (
    <PatientIntl namespaces={['Find', 'Code', 'Fields', 'Clinic']}>
      <header>
        <h1 className="text-3xl font-bold">{t('title')}</h1>
      </header>
      <FindTokens slug={slug} />
    </PatientIntl>
  );
}

/** "Find my token" (F3 lost link, Phase 3.4): phone → code → today's tokens at this clinic. */
export default function FindTokenPage({ params }: PageProps<'/c/[slug]/find'>) {
  return (
    <PatientShell>
      <Suspense fallback={<LoadingBlock />}>
        <FindContent params={params} />
      </Suspense>
    </PatientShell>
  );
}
