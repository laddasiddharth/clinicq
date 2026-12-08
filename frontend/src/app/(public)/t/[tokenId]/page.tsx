import type { TokenView } from '@clinicq/shared';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { PatientIntl } from '@/components/PatientIntl';
import { Alert, LoadingBlock, PatientShell } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { TokenStatus } from './TokenStatus';

export const metadata: Metadata = { title: 'My token' };

// Params, the language (D-47) and the token are request-time: read inside <Suspense>.
async function TokenContent({ params }: { params: PageProps<'/t/[tokenId]'>['params'] }) {
  const { tokenId } = await params;
  let token: TokenView;
  try {
    token = await api<TokenView>(`/public/tokens/${encodeURIComponent(tokenId)}`);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) notFound();
    const t = await getTranslations('Token');
    return (
      <PatientIntl namespaces={[]}>
        <Alert>{t('loadError')}</Alert>
      </PatientIntl>
    );
  }
  return (
    <PatientIntl namespaces={['Token']}>
      <TokenStatus initial={token} />
    </PatientIntl>
  );
}

export default function TokenPage({ params }: PageProps<'/t/[tokenId]'>) {
  return (
    <PatientShell>
      <Suspense fallback={<LoadingBlock />}>
        <TokenContent params={params} />
      </Suspense>
    </PatientShell>
  );
}
