import type { TokenView } from '@clinicq/shared';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { Alert, PatientShell } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { TokenStatus } from './TokenStatus';

export const metadata: Metadata = { title: 'My token' };

async function TokenContent({ params }: { params: PageProps<'/t/[tokenId]'>['params'] }) {
  const { tokenId } = await params;
  let token: TokenView;
  try {
    token = await api<TokenView>(`/public/tokens/${encodeURIComponent(tokenId)}`);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) notFound();
    return <Alert>Could not load your token. Please refresh the page.</Alert>;
  }
  return <TokenStatus initial={token} />;
}

export default function TokenPage({ params }: PageProps<'/t/[tokenId]'>) {
  return (
    <PatientShell>
      <Suspense fallback={<p className="text-slate-500">Loading your token…</p>}>
        <TokenContent params={params} />
      </Suspense>
    </PatientShell>
  );
}
