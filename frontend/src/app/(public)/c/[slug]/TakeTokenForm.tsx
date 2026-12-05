'use client';

import { CreateTokenInput, type IssueTokenResponse, type PublicDoctor } from '@clinicq/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { Alert, Button, TextField } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { formatDayTime, formatTime, people } from '@/lib/format';
import { type FieldErrors, fieldErrors } from '@/lib/forms';

function closedText(d: PublicDoctor): string {
  switch (d.closedReason) {
    case 'TOO_EARLY':
      return d.nextOpenAt
        ? `Starts at ${formatTime(d.nextOpenAt)}. Tokens open 1 hour before.`
        : 'Not open yet';
    case 'CLOSED':
      return d.nextOpenAt
        ? `Done for today. Next: ${formatDayTime(d.nextOpenAt)}`
        : 'Done for today';
    case 'NO_HOURS':
      return 'Not taking tokens online';
    default:
      return '';
  }
}

/** Step 1: pick a doctor. Step 2: name + phone → token → /t/[id]. */
export function TakeTokenForm({ doctors }: { doctors: PublicDoctor[] }) {
  const router = useRouter();
  const open = doctors.filter((d) => d.isOpenNow);
  const [doctorId, setDoctorId] = useState<string | null>(open.length === 1 ? open[0]!.id : null);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  if (doctors.length === 0) {
    return <Alert tone="info">No doctors are available today. Please contact the clinic.</Alert>;
  }

  const doctor = doctors.find((d) => d.id === doctorId);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!doctor || submitting) return;
    const parsed = CreateTokenInput.safeParse({ patientName: name, patientPhone: phone });
    if (!parsed.success) {
      setErrors(fieldErrors(parsed.error));
      return;
    }
    setErrors({});
    setFormError(null);
    setSubmitting(true);
    try {
      const res = await api<IssueTokenResponse>(`/public/doctors/${doctor.id}/tokens`, {
        method: 'POST',
        body: { patientName: name, patientPhone: phone },
      });
      router.push(`/t/${res.token.id}`);
      // cacheComponents keeps this page alive (Activity); Back would show it still "submitting".
      setName('');
      setPhone('');
      setSubmitting(false);
    } catch (err) {
      setFormError(
        err instanceof ApiError ? err.message : 'Something went wrong. Please try again.',
      );
      setSubmitting(false);
    }
  }

  if (!doctor) {
    return (
      <section className="flex flex-col gap-3">
        <h2 className="text-xl font-semibold">Choose a doctor</h2>
        <ul className="flex flex-col gap-3">
          {doctors.map((d) => (
            <li key={d.id}>
              <button
                type="button"
                disabled={!d.isOpenNow}
                onClick={() => setDoctorId(d.id)}
                className="flex min-h-12 w-full flex-col items-start gap-1 rounded-xl border border-slate-300 p-4 text-left hover:border-teal-700 disabled:cursor-not-allowed disabled:bg-slate-50 disabled:hover:border-slate-300"
              >
                <span className="text-xl font-semibold">{d.name}</span>
                {d.specialty && <span className="text-slate-600">{d.specialty}</span>}
                <span className={d.isOpenNow ? 'text-teal-800' : 'text-slate-500'}>
                  {d.isOpenNow ? `${people(d.waitingCount)} waiting` : closedText(d)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </section>
    );
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
      <div className="rounded-xl bg-teal-50 p-4">
        <p className="text-xl font-semibold">{doctor.name}</p>
        <p className="text-teal-900">{people(doctor.waitingCount)} waiting</p>
        {open.length > 1 && (
          <button
            type="button"
            onClick={() => setDoctorId(null)}
            className="mt-1 min-h-12 text-teal-800 underline"
          >
            Change doctor
          </button>
        )}
      </div>

      <TextField
        id="patientName"
        label="Patient name"
        autoComplete="name"
        value={name}
        onChange={(e) => setName(e.target.value)}
        error={errors.patientName}
      />
      <TextField
        id="patientPhone"
        label="Mobile number"
        type="tel"
        inputMode="tel"
        autoComplete="tel"
        placeholder="98765 43210"
        value={phone}
        onChange={(e) => setPhone(e.target.value)}
        error={errors.patientPhone}
      />

      {formError && <Alert>{formError}</Alert>}

      <Button type="submit" disabled={submitting}>
        {submitting ? 'Getting your token…' : 'Get my token'}
      </Button>
    </form>
  );
}
