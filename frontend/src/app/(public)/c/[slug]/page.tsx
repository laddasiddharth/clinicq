import type { PublicClinicResponse } from '@clinicq/shared';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { Alert, PatientShell } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { TakeTokenForm } from './TakeTokenForm';

export const metadata: Metadata = { title: 'Take a token' };

// Params and live clinic data are request-time, so they're read inside <Suspense>.
async function ClinicContent({ params }: { params: PageProps<'/c/[slug]'>['params'] }) {
  const { slug } = await params;
  let data: PublicClinicResponse;
  try {
    data = await api<PublicClinicResponse>(`/public/clinics/${encodeURIComponent(slug)}`);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) notFound();
    return <Alert>Could not load the clinic. Please try again in a moment.</Alert>;
  }

  return (
    <>
      <header>
        <h1 className="text-3xl font-bold">{data.clinic.name}</h1>
        {data.clinic.address && <p className="mt-1 text-slate-600">{data.clinic.address}</p>}
      </header>
      <TakeTokenForm doctors={data.doctors} otpRequired={data.otpRequired} />
      {/* Finding a token needs a phone code; without SMS there is none to send (D-41). */}
      {data.otpAvailable && (
        <p className="text-slate-700">
          Already have a token?{' '}
          <Link href={`/c/${data.clinic.slug}/find`} className="text-teal-800 underline">
            Find my token
          </Link>
        </p>
      )}
    </>
  );
}

export default function TakeTokenPage({ params }: PageProps<'/c/[slug]'>) {
  return (
    <PatientShell>
      <Suspense fallback={<p className="text-slate-500">Loading clinic…</p>}>
        <ClinicContent params={params} />
      </Suspense>
    </PatientShell>
  );
}
