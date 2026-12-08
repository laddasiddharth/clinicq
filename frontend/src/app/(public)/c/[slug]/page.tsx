import type { PublicClinicResponse } from '@clinicq/shared';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { PatientIntl } from '@/components/PatientIntl';
import { Alert, LoadingBlock, PatientShell } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { TakeTokenForm } from './TakeTokenForm';

export const metadata: Metadata = { title: 'Take a token' };

// Params, the language (D-47) and live clinic data are request-time: read inside <Suspense>.
async function ClinicContent({ params }: { params: PageProps<'/c/[slug]'>['params'] }) {
  const { slug } = await params;
  const t = await getTranslations('Clinic');
  let data: PublicClinicResponse;
  try {
    data = await api<PublicClinicResponse>(`/public/clinics/${encodeURIComponent(slug)}`);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) notFound();
    return (
      <PatientIntl namespaces={[]}>
        <Alert>{t('loadError')}</Alert>
      </PatientIntl>
    );
  }

  return (
    <PatientIntl namespaces={['Clinic', 'Code', 'Fields']}>
      <header>
        <h1 className="text-3xl font-bold">{data.clinic.name}</h1>
        {data.clinic.address && <p className="mt-1 text-slate-600">{data.clinic.address}</p>}
      </header>
      <TakeTokenForm doctors={data.doctors} otpRequired={data.otpRequired} />
      {/* Finding a token needs a phone code; without SMS there is none to send (D-41). */}
      {data.otpAvailable && (
        <p className="text-slate-700">
          {t('haveToken')}{' '}
          <Link href={`/c/${data.clinic.slug}/find`} className="text-teal-800 underline">
            {t('findMyToken')}
          </Link>
        </p>
      )}
    </PatientIntl>
  );
}

export default function TakeTokenPage({ params }: PageProps<'/c/[slug]'>) {
  return (
    <PatientShell>
      <Suspense fallback={<LoadingBlock />}>
        <ClinicContent params={params} />
      </Suspense>
    </PatientShell>
  );
}
