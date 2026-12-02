import { Suspense } from 'react';
import { Placeholder } from '@/components/Placeholder';

async function TokenId({ params }: { params: PageProps<'/t/[tokenId]'>['params'] }) {
  const { tokenId } = await params;
  return <p>Token: {tokenId}</p>;
}

export default function MyTokenPage({ params }: PageProps<'/t/[tokenId]'>) {
  return (
    <Placeholder title="My token" phase={2}>
      <Suspense fallback={<p>Loading…</p>}>
        <TokenId params={params} />
      </Suspense>
    </Placeholder>
  );
}
