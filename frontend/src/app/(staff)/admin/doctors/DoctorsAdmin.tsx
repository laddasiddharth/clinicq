'use client';

import { DoctorInput, DoctorUpdateInput, type StaffDoctor } from '@clinicq/shared';
import Link from 'next/link';
import { type FormEvent, useEffect, useState } from 'react';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Alert, Button, TextField } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { type FieldErrors, fieldErrors } from '@/lib/forms';
import { useMe } from '../useMe';

type Draft = {
  name: string;
  specialty: string;
  dailyTokenLimit: string;
  avgConsultMinutes: string;
};

const emptyDraft: Draft = {
  name: '',
  specialty: '',
  dailyTokenLimit: '60',
  avgConsultMinutes: '8',
};

const toDraft = (d: StaffDoctor): Draft => ({
  name: d.name,
  specialty: d.specialty ?? '',
  dailyTokenLimit: String(d.dailyTokenLimit),
  avgConsultMinutes: String(d.avgConsultMinutes),
});

const fetchDoctors = () => api<{ doctors: StaffDoctor[] }>('/doctors').then((r) => r.doctors);

const message = (err: unknown, fallback: string) =>
  err instanceof ApiError ? err.message : fallback;

/** Doctor fields, shared by "Add" and "Edit". Validates with the server's schema. */
function DoctorForm({
  idPrefix,
  initial,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  idPrefix: string;
  initial: Draft;
  submitLabel: string;
  onSubmit: (body: DoctorInput) => Promise<void>;
  onCancel?: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (key: keyof Draft) => (e: { target: { value: string } }) =>
    setDraft((d) => ({ ...d, [key]: e.target.value }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const parsed = DoctorInput.safeParse(draft);
    if (!parsed.success) {
      setErrors(fieldErrors(parsed.error));
      return;
    }
    setErrors({});
    setFormError(null);
    setBusy(true);
    try {
      await onSubmit(parsed.data);
      setDraft(initial === emptyDraft ? emptyDraft : draft);
    } catch (err) {
      setFormError(message(err, 'Could not save. Try again.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          id={`${idPrefix}-name`}
          label="Name"
          value={draft.name}
          onChange={set('name')}
          error={errors.name}
        />
        <TextField
          id={`${idPrefix}-specialty`}
          label="Specialty (optional)"
          value={draft.specialty}
          onChange={set('specialty')}
          error={errors.specialty}
        />
        <TextField
          id={`${idPrefix}-limit`}
          label="Tokens per day"
          inputMode="numeric"
          value={draft.dailyTokenLimit}
          onChange={set('dailyTokenLimit')}
          error={errors.dailyTokenLimit}
        />
        <TextField
          id={`${idPrefix}-minutes`}
          label="Minutes per patient"
          inputMode="numeric"
          value={draft.avgConsultMinutes}
          onChange={set('avgConsultMinutes')}
          error={errors.avgConsultMinutes}
        />
      </div>
      {formError && <Alert>{formError}</Alert>}
      <div className="flex flex-wrap gap-3">
        <Button type="submit" disabled={busy}>
          {busy ? 'Saving…' : submitLabel}
        </Button>
        {onCancel && (
          <Button variant="secondary" onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}

function Badge({ tone, children }: { tone: 'grey' | 'amber' | 'rose'; children: string }) {
  const styles = {
    grey: 'bg-slate-100 text-slate-700',
    amber: 'bg-amber-100 text-amber-900',
    rose: 'bg-rose-100 text-rose-900',
  }[tone];
  return (
    <span className={`rounded-full px-3 py-1 text-sm font-semibold ${styles}`}>{children}</span>
  );
}

/**
 * /admin/doctors (D-36). The owner adds, edits and (de)activates doctors and opens
 * their hours; the owner and reception can mark a doctor absent for today.
 */
export function DoctorsAdmin() {
  const { me, error: meError } = useMe();
  const [doctors, setDoctors] = useState<StaffDoctor[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'info' | 'error'; text: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  /** The doctor whose "Absent today" is waiting for a yes. */
  const [absentAsk, setAbsentAsk] = useState<StaffDoctor | null>(null);
  const [deactivateAsk, setDeactivateAsk] = useState<StaffDoctor | null>(null);

  useEffect(() => {
    if (!me) return;
    let cancelled = false;
    fetchDoctors()
      .then((list) => {
        if (!cancelled) setDoctors(list);
      })
      .catch((err: unknown) => {
        if (!cancelled) setLoadError(message(err, 'Could not load doctors.'));
      });
    return () => {
      cancelled = true;
    };
  }, [me]);

  const replace = (doctor: StaffDoctor) =>
    setDoctors((list) => list?.map((d) => (d.id === doctor.id ? doctor : d)) ?? null);

  async function setActive(doctor: StaffDoctor, isActive: boolean) {
    setBusyId(doctor.id);
    setNotice(null);
    try {
      const body = DoctorUpdateInput.parse({ isActive });
      const res = await api<{ doctor: StaffDoctor }>(`/doctors/${doctor.id}`, {
        method: 'PATCH',
        body,
      });
      replace(res.doctor);
    } catch (err) {
      setNotice({ tone: 'error', text: message(err, 'Could not save. Try again.') });
    } finally {
      setBusyId(null);
    }
  }

  /** After the ConfirmDialog's yes. */
  async function markAbsent(doctor: StaffDoctor) {
    setBusyId(doctor.id);
    setNotice(null);
    try {
      await api(`/doctors/${doctor.id}/absent`, { method: 'POST' });
      setDoctors(await fetchDoctors());
      setNotice({ tone: 'info', text: `${doctor.name} is marked absent today.` });
    } catch (err) {
      setNotice({ tone: 'error', text: message(err, 'Could not mark absent. Try again.') });
    } finally {
      setBusyId(null);
    }
  }

  const error = meError ?? loadError;
  if (error) {
    return (
      <main className="mx-auto w-full max-w-3xl p-6">
        <Alert>{error}</Alert>
      </main>
    );
  }
  if (!me || !doctors) return <main className="p-6 text-lg text-slate-500">Loading…</main>;

  const isOwner = me.role === 'OWNER';
  const isDesk = me.role === 'OWNER' || me.role === 'RECEPTIONIST';

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-6 p-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold">Doctors</h1>
          {!isOwner && (
            <p className="mt-1 text-lg text-slate-600">Only the clinic owner can change doctors.</p>
          )}
        </div>
        {isOwner && !adding && <Button onClick={() => setAdding(true)}>Add doctor</Button>}
      </div>

      {adding && (
        <section className="rounded-xl border border-teal-700 p-4" aria-labelledby="add-heading">
          <h2 id="add-heading" className="mb-4 text-xl font-bold">
            Add a doctor
          </h2>
          <DoctorForm
            idPrefix="new"
            initial={emptyDraft}
            submitLabel="Add doctor"
            onCancel={() => setAdding(false)}
            onSubmit={async (body) => {
              const res = await api<{ doctor: StaffDoctor }>('/doctors', { method: 'POST', body });
              setDoctors((list) =>
                [...(list ?? []), res.doctor].sort((a, b) => a.name.localeCompare(b.name)),
              );
              setAdding(false);
              setNotice({ tone: 'info', text: `${res.doctor.name} added. Now set their hours.` });
            }}
          />
        </section>
      )}

      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      {doctors.length === 0 ? (
        <p className="text-lg text-slate-600">No doctors yet.</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {doctors.map((d) => (
            <li key={d.id} className="rounded-xl border border-slate-200 p-4">
              {editing === d.id ? (
                <DoctorForm
                  idPrefix={`edit-${d.id}`}
                  initial={toDraft(d)}
                  submitLabel="Save"
                  onCancel={() => setEditing(null)}
                  onSubmit={async (body) => {
                    const res = await api<{ doctor: StaffDoctor }>(`/doctors/${d.id}`, {
                      method: 'PATCH',
                      body,
                    });
                    replace(res.doctor);
                    setEditing(null);
                  }}
                />
              ) : (
                <div className="flex flex-col gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-xl font-bold">{d.name}</h2>
                    {!d.isActive && <Badge tone="grey">Inactive</Badge>}
                    {d.isActive && !d.hasHours && <Badge tone="amber">No hours</Badge>}
                    {d.isActive && d.todayStatus === 'CLOSED' && (
                      <Badge tone="rose">Closed today</Badge>
                    )}
                  </div>
                  <p className="text-base text-slate-600">
                    {[
                      d.specialty,
                      `${d.dailyTokenLimit} tokens a day`,
                      `${d.avgConsultMinutes} min per patient`,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {isOwner && (
                      <>
                        <Link
                          href={`/admin/doctors/${d.id}/hours`}
                          className={`flex min-h-12 items-center rounded-xl px-4 text-lg font-semibold ${
                            d.isActive && !d.hasHours
                              ? 'bg-teal-700 text-white hover:bg-teal-800'
                              : 'border border-slate-300 bg-white hover:border-teal-700'
                          }`}
                        >
                          {d.isActive && !d.hasHours ? 'Set hours' : 'Hours'}
                        </Link>
                        <Button variant="secondary" onClick={() => setEditing(d.id)}>
                          Edit
                        </Button>
                      </>
                    )}
                    {isDesk && d.isActive && d.todayStatus !== 'CLOSED' && (
                      <Button
                        variant="secondary"
                        disabled={busyId === d.id}
                        onClick={() => setAbsentAsk(d)}
                      >
                        Absent today
                      </Button>
                    )}
                    {isOwner && (
                      <Button
                        variant="secondary"
                        disabled={busyId === d.id}
                        // Deactivating hides them from patients: ask first.
                        onClick={() => (d.isActive ? setDeactivateAsk(d) : void setActive(d, true))}
                      >
                        {d.isActive ? 'Deactivate' : 'Reactivate'}
                      </Button>
                    )}
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      <ConfirmDialog
        open={absentAsk !== null}
        title={`Mark ${absentAsk?.name ?? 'this doctor'} absent today?`}
        confirmLabel="Mark absent"
        onCancel={() => setAbsentAsk(null)}
        onConfirm={() => {
          const doctor = absentAsk;
          setAbsentAsk(null);
          if (doctor) void markAbsent(doctor);
        }}
      >
        <p>Today’s queue closes and anyone waiting is told the doctor is unavailable.</p>
        <p>You can undo it on the reception panel for 30 seconds.</p>
      </ConfirmDialog>

      <ConfirmDialog
        open={deactivateAsk !== null}
        title={`Deactivate ${deactivateAsk?.name ?? 'this doctor'}?`}
        confirmLabel="Deactivate"
        onCancel={() => setDeactivateAsk(null)}
        onConfirm={() => {
          const doctor = deactivateAsk;
          setDeactivateAsk(null);
          if (doctor) void setActive(doctor, false);
        }}
      >
        <p>Patients can no longer take tokens for them. Their history and reports are kept.</p>
        <p>You can reactivate them here at any time.</p>
      </ConfirmDialog>
    </main>
  );
}
