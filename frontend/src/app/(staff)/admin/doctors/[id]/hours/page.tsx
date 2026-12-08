import type { Metadata } from 'next';
import { Suspense } from 'react';
import { HoursEditor } from './HoursEditor';

export const metadata: Metadata = { title: 'Opening hours' };

/** `params` is read inside Suspense (cacheComponents: reading it outside Suspense fails the build). */
async function Editor({ params }: { params: PageProps<'/admin/doctors/[id]/hours'>['params'] }) {
  const { id } = await params;
  return <HoursEditor doctorId={id} />;
}

export default function HoursPage({ params }: PageProps<'/admin/doctors/[id]/hours'>) {
  return (
    <Suspense fallback={<main className="p-6 text-lg text-slate-500">Loading…</main>}>
      <Editor params={params} />
    </Suspense>
  );
}
