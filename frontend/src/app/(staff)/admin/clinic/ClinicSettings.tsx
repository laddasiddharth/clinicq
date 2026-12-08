'use client';

import { type ClinicMeResponse, UpdateClinicInput } from '@clinicq/shared';
import { type FormEvent, useEffect, useState } from 'react';
import { Alert, Button, TextField } from '@/components/ui';
import { clinicLink } from '@/lib/webUrl';
import { api, ApiError } from '@/lib/api';
import { type FieldErrors, fieldErrors } from '@/lib/forms';
import { useMe } from '../useMe';

/** IANA zones this browser knows, with the clinic's current one always included. */
function timeZones(current: string): string[] {
  let zones: string[] = [];
  try {
    zones = Intl.supportedValuesOf('timeZone');
  } catch {
    zones = ['Asia/Kolkata', 'Asia/Dubai', 'Asia/Singapore', 'Europe/London', 'UTC'];
  }
  return zones.includes(current) ? zones : [current, ...zones];
}

/** /admin/clinic (D-36): name, address, phone, timezone. The link can't change. */
export function ClinicSettings() {
  const { me, error: meError } = useMe();
  const [clinic, setClinic] = useState<ClinicMeResponse['clinic'] | null>(null);
  const [form, setForm] = useState({ name: '', address: '', phone: '', timezone: '' });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'info' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!me) return;
    let cancelled = false;
    api<ClinicMeResponse>('/clinics/me')
      .then(({ clinic: c }) => {
        if (cancelled) return;
        setClinic(c);
        setForm({
          name: c.name,
          address: c.address ?? '',
          phone: c.phone ?? '',
          timezone: c.timezone,
        });
      })
      .catch((err: unknown) => {
        if (!cancelled) setLoadError(err instanceof ApiError ? err.message : 'Could not load.');
      });
    return () => {
      cancelled = true;
    };
  }, [me]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const parsed = UpdateClinicInput.safeParse(form);
    if (!parsed.success) {
      setErrors(fieldErrors(parsed.error));
      return;
    }
    setErrors({});
    setNotice(null);
    setBusy(true);
    try {
      const res = await api<ClinicMeResponse>('/clinics/me', {
        method: 'PATCH',
        body: parsed.data,
      });
      setClinic(res.clinic);
      setNotice({ tone: 'info', text: 'Saved.' });
    } catch (err) {
      setNotice({ tone: 'error', text: err instanceof ApiError ? err.message : 'Could not save.' });
    } finally {
      setBusy(false);
    }
  }

  const error = meError ?? loadError;
  if (error) {
    return (
      <main className="mx-auto w-full max-w-xl p-6">
        <Alert>{error}</Alert>
      </main>
    );
  }
  if (!me || !clinic) return <main className="p-6 text-lg text-slate-500">Loading…</main>;
  const isOwner = me.role === 'OWNER';

  return (
    <main className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-6 p-6">
      <div>
        <h1 className="text-3xl font-bold">Clinic details</h1>
        <p className="mt-1 text-lg text-slate-600">
          Patient link:{' '}
          <span className="break-all font-mono text-slate-900">{clinicLink(clinic.slug)}</span> (it
          is on your printed poster, so it can&apos;t change).
        </p>
      </div>
      {!isOwner && <Alert tone="info">Only the clinic owner can change these.</Alert>}
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <fieldset disabled={!isOwner || busy} className="flex flex-col gap-4">
          <TextField
            id="clinic-name"
            label="Clinic name"
            value={form.name}
            onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
            error={errors.name}
          />
          <TextField
            id="clinic-address"
            label="Address (optional)"
            value={form.address}
            onChange={(e) => setForm((f) => ({ ...f, address: e.target.value }))}
            error={errors.address}
          />
          <TextField
            id="clinic-phone"
            label="Phone (optional)"
            type="tel"
            value={form.phone}
            onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))}
            error={errors.phone}
          />
          <div className="flex flex-col gap-1">
            <label htmlFor="clinic-tz" className="font-medium">
              Time zone
            </label>
            <select
              id="clinic-tz"
              value={form.timezone}
              onChange={(e) => setForm((f) => ({ ...f, timezone: e.target.value }))}
              aria-describedby="clinic-tz-help"
              className="min-h-12 rounded-xl border border-slate-300 bg-white px-3 text-lg outline-none focus:border-teal-700 focus:ring-2 focus:ring-teal-700/20"
            >
              {timeZones(clinic.timezone).map((tz) => (
                <option key={tz} value={tz}>
                  {tz}
                </option>
              ))}
            </select>
            <p id="clinic-tz-help" className="text-base text-slate-600">
              Opening hours and &ldquo;today&rdquo; follow this zone.
            </p>
            {errors.timezone && <p className="text-base text-rose-700">{errors.timezone}</p>}
          </div>
        </fieldset>
        {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
        {isOwner && (
          <Button type="submit" disabled={busy}>
            {busy ? 'Saving…' : 'Save'}
          </Button>
        )}
      </form>
    </main>
  );
}
