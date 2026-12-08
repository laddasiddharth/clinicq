'use client';

import type { ClinicMeResponse } from '@clinicq/shared';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Alert } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { clinicLink } from '@/lib/webUrl';

interface Step {
  title: string;
  detail: string;
  href: string;
  action: string;
  /** null = can't tell (printing happens outside the app). */
  done: boolean | null;
}

function stepsFor({ setup }: ClinicMeResponse): Step[] {
  const missingHours = setup.doctors - setup.doctorsWithHours;
  return [
    {
      title: 'Add a doctor',
      detail:
        setup.doctors > 0
          ? `${setup.doctors} doctor${setup.doctors === 1 ? '' : 's'} added.`
          : 'Each doctor gets their own queue.',
      href: '/admin/doctors',
      action: 'Add doctor',
      done: setup.doctors > 0,
    },
    {
      title: 'Set opening hours',
      detail:
        setup.doctors === 0
          ? 'Patients can take tokens from an hour before each session.'
          : missingHours > 0
            ? `${missingHours} doctor${missingHours === 1 ? ' has' : 's have'} no hours yet.`
            : 'Every doctor has hours.',
      href: '/admin/doctors',
      action: 'Set hours',
      done: setup.doctors > 0 && missingHours === 0,
    },
    {
      title: 'Print the QR poster',
      detail: 'Put it at the entrance. Patients scan it to take a token.',
      href: '/admin/poster',
      action: 'Open poster',
      done: null,
    },
  ];
}

/** /admin onboarding checklist: add doctor → hours → print poster. */
export function Onboarding() {
  const router = useRouter();
  const [data, setData] = useState<ClinicMeResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api<ClinicMeResponse>('/clinics/me')
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) router.replace('/login');
        else setError(err instanceof ApiError ? err.message : 'Could not load your clinic.');
      });
    return () => {
      cancelled = true;
    };
  }, [router]);

  if (error) {
    return (
      <main className="mx-auto w-full max-w-xl p-6">
        <Alert>{error}</Alert>
      </main>
    );
  }
  if (!data) return <main className="p-6 text-lg text-slate-500">Loading…</main>;

  const steps = stepsFor(data);
  // One primary action: the first step not done yet (the poster when all else is done).
  const current = steps.findIndex((s) => s.done !== true);

  return (
    <main className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-6 p-6">
      <div>
        <p className="text-sm font-semibold uppercase tracking-wide text-teal-700">ClinicQ</p>
        <h1 className="text-3xl font-bold">{data.clinic.name}</h1>
        <p className="mt-1 text-lg text-slate-600">
          Patient link:{' '}
          <a
            href={clinicLink(data.clinic.slug)}
            className="break-all font-mono text-slate-900 underline underline-offset-2"
          >
            {clinicLink(data.clinic.slug)}
          </a>
        </p>
      </div>

      <section aria-labelledby="setup-heading" className="flex flex-col gap-3">
        <h2 id="setup-heading" className="text-xl font-bold">
          Get ready for your first patient
        </h2>
        <ol className="flex flex-col gap-3">
          {steps.map((step, i) => (
            <li
              key={step.title}
              className={`flex flex-wrap items-center gap-x-4 gap-y-3 rounded-xl border p-4 ${
                i === current ? 'border-teal-700 bg-teal-50' : 'border-slate-200'
              }`}
            >
              <span
                aria-hidden
                className={`flex size-9 shrink-0 items-center justify-center rounded-full text-lg font-bold ${
                  step.done ? 'bg-teal-700 text-white' : 'bg-slate-200 text-slate-700'
                }`}
              >
                {step.done ? '✓' : i + 1}
              </span>
              <div className="min-w-0 flex-1 basis-48">
                <p className="text-lg font-semibold">
                  {step.title}
                  {step.done && <span className="sr-only"> (done)</span>}
                </p>
                <p className="text-base text-slate-600">{step.detail}</p>
              </div>
              <Link
                href={step.href}
                className={`flex min-h-12 w-full shrink-0 items-center justify-center rounded-xl px-4 text-lg font-semibold sm:w-auto ${
                  i === current
                    ? 'bg-teal-700 text-white hover:bg-teal-800'
                    : 'border border-slate-300 bg-white hover:border-teal-700'
                }`}
              >
                {step.action}
              </Link>
            </li>
          ))}
        </ol>
      </section>

      <Link href="/panel" className="text-lg font-semibold text-teal-700 underline">
        Go to the reception panel
      </Link>
    </main>
  );
}
