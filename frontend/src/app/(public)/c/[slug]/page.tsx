import { Suspense } from 'react';
import { Placeholder } from '@/components/Placeholder';

// Params are runtime data under Cache Components, so read them inside <Suspense>.
async function ClinicSlug({ params }: { params: PageProps<'/c/[slug]'>['params'] }) {
  const { slug } = await params;
  return <p>Clinic: {slug}</p>;
}

export default function TakeTokenPage({ params }: PageProps<'/c/[slug]'>) {
  return (
    <Placeholder title="Take a token" phase={1}>
      <Suspense fallback={<p>Loading…</p>}>
        <ClinicSlug params={params} />
      </Suspense>
    </Placeholder>
  );
}
