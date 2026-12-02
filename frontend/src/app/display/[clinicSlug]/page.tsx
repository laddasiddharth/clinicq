import { Suspense } from 'react';
import { Placeholder } from '@/components/Placeholder';

async function ClinicSlug({ params }: { params: PageProps<'/display/[clinicSlug]'>['params'] }) {
  const { clinicSlug } = await params;
  return <p>Clinic: {clinicSlug}</p>;
}

export default function DisplayPage({ params }: PageProps<'/display/[clinicSlug]'>) {
  return (
    <Placeholder title="Waiting-room display" phase={2}>
      <Suspense fallback={<p>Loading…</p>}>
        <ClinicSlug params={params} />
      </Suspense>
    </Placeholder>
  );
}
