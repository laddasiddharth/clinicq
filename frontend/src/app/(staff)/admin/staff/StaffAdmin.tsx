'use client';

import {
  ResetPasswordInput,
  type StaffDoctor,
  StaffInput,
  type StaffListResponse,
  type StaffMember,
  type StaffRole,
  StaffUpdateInput,
} from '@clinicq/shared';
import { type FormEvent, type SelectHTMLAttributes, useEffect, useState } from 'react';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Alert, Button, TextField } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { type FieldErrors, fieldErrors } from '@/lib/forms';
import { useMe } from '../useMe';

const ROLE_LABELS: Record<StaffRole, string> = {
  OWNER: 'Owner',
  RECEPTIONIST: 'Reception',
  DOCTOR: 'Doctor',
};

const message = (err: unknown, fallback: string) =>
  err instanceof ApiError ? err.message : fallback;

function SelectField({
  id,
  label,
  error,
  children,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement> & { id: string; label: string; error?: string }) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="font-medium">
        {label}
      </label>
      <select
        id={id}
        {...props}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        className="min-h-12 rounded-xl border border-slate-300 bg-white px-3 text-lg outline-none focus:border-teal-700 focus:ring-2 focus:ring-teal-700/20 aria-invalid:border-rose-600"
      >
        {children}
      </select>
      {error && (
        <p id={`${id}-error`} className="text-base text-rose-700">
          {error}
        </p>
      )}
    </div>
  );
}

/** Role + (for DOCTOR) which doctor. Doctors already linked to someone else are left out. */
function RoleFields({
  idPrefix,
  role,
  doctorId,
  doctors,
  onRole,
  onDoctor,
  errors,
}: {
  idPrefix: string;
  role: StaffRole;
  doctorId: string;
  doctors: StaffDoctor[];
  onRole: (r: StaffRole) => void;
  onDoctor: (id: string) => void;
  errors: FieldErrors;
}) {
  return (
    <>
      <SelectField
        id={`${idPrefix}-role`}
        label="Role"
        value={role}
        onChange={(e) => onRole(e.target.value as StaffRole)}
        error={errors.role}
      >
        <option value="RECEPTIONIST">Reception — runs the queue</option>
        <option value="DOCTOR">Doctor — sees their own queue</option>
        <option value="OWNER">Owner — everything, incl. admin</option>
      </SelectField>
      {role === 'DOCTOR' && (
        <SelectField
          id={`${idPrefix}-doctor`}
          label="Which doctor"
          value={doctorId}
          onChange={(e) => onDoctor(e.target.value)}
          error={errors.doctorId}
        >
          <option value="">Choose…</option>
          {doctors.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </SelectField>
      )}
    </>
  );
}

function AddStaffForm({
  doctors,
  onAdded,
  onCancel,
}: {
  doctors: StaffDoctor[];
  onAdded: (m: StaffMember) => void;
  onCancel: () => void;
}) {
  const [form, setForm] = useState({
    name: '',
    email: '',
    password: '',
    role: 'RECEPTIONIST' as StaffRole,
    doctorId: '',
  });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const parsed = StaffInput.safeParse({
      ...form,
      doctorId: form.role === 'DOCTOR' && form.doctorId ? form.doctorId : null,
    });
    if (!parsed.success) {
      setErrors(fieldErrors(parsed.error));
      return;
    }
    setErrors({});
    setFormError(null);
    setBusy(true);
    try {
      const res = await api<{ member: StaffMember }>('/staff', {
        method: 'POST',
        body: parsed.data,
      });
      onAdded(res.member);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'EMAIL_TAKEN') setErrors({ email: err.message });
      else if (err instanceof ApiError && err.code === 'DOCTOR_LINKED')
        setErrors({ doctorId: err.message });
      else setFormError(message(err, 'Could not add. Try again.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          id="new-name"
          label="Name"
          autoComplete="off"
          value={form.name}
          onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
          error={errors.name}
        />
        <TextField
          id="new-email"
          label="Email (their login)"
          type="email"
          autoComplete="off"
          value={form.email}
          onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
          error={errors.email}
        />
        <TextField
          id="new-password"
          label="Starting password"
          type="password"
          autoComplete="new-password"
          value={form.password}
          onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))}
          error={errors.password}
        />
        <RoleFields
          idPrefix="new"
          role={form.role}
          doctorId={form.doctorId}
          doctors={doctors}
          onRole={(role) => setForm((f) => ({ ...f, role }))}
          onDoctor={(doctorId) => setForm((f) => ({ ...f, doctorId }))}
          errors={errors}
        />
      </div>
      {formError && <Alert>{formError}</Alert>}
      <div className="flex flex-wrap gap-3">
        <Button type="submit" disabled={busy}>
          {busy ? 'Adding…' : 'Add account'}
        </Button>
        <Button variant="secondary" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** One account's row: edit name/role, reset password, (de)activate. */
function StaffRow({
  member,
  isSelf,
  doctors,
  onChanged,
}: {
  member: StaffMember;
  isSelf: boolean;
  doctors: StaffDoctor[];
  onChanged: (m: StaffMember) => void;
}) {
  const [mode, setMode] = useState<'view' | 'edit' | 'password'>('view');
  const [draft, setDraft] = useState({
    name: member.name,
    role: member.role,
    doctorId: member.doctorId ?? '',
  });
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [notice, setNotice] = useState<{ tone: 'info' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [askDeactivate, setAskDeactivate] = useState(false);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setNotice(null);
    try {
      await fn();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'DOCTOR_LINKED')
        setErrors({ doctorId: err.message });
      else setNotice({ tone: 'error', text: message(err, 'Could not save. Try again.') });
    } finally {
      setBusy(false);
    }
  }

  async function saveEdit(e: FormEvent) {
    e.preventDefault();
    const parsed = StaffUpdateInput.safeParse({
      name: draft.name,
      role: draft.role,
      doctorId: draft.role === 'DOCTOR' ? draft.doctorId || null : null,
    });
    if (!parsed.success) return setErrors(fieldErrors(parsed.error));
    if (draft.role === 'DOCTOR' && !draft.doctorId) {
      return setErrors({ doctorId: 'Choose which doctor this account is for' });
    }
    setErrors({});
    await run(async () => {
      const res = await api<{ member: StaffMember }>(`/staff/${member.id}`, {
        method: 'PATCH',
        body: parsed.data,
      });
      onChanged(res.member);
      setMode('view');
    });
  }

  async function savePassword(e: FormEvent) {
    e.preventDefault();
    const parsed = ResetPasswordInput.safeParse({ password });
    if (!parsed.success) return setErrors(fieldErrors(parsed.error));
    setErrors({});
    await run(async () => {
      await api(`/staff/${member.id}/password`, { method: 'POST', body: parsed.data });
      setPassword('');
      setMode('view');
      setNotice({
        tone: 'info',
        text: `Password changed. ${member.name} is logged out everywhere and must use the new one.`,
      });
    });
  }

  const toggleActive = () =>
    run(async () => {
      const res = await api<{ member: StaffMember }>(`/staff/${member.id}`, {
        method: 'PATCH',
        body: { isActive: !member.isActive },
      });
      onChanged(res.member);
    });

  // A doctor already linked to someone else can't be picked, except this account's own.
  const choosable = doctors.filter((d) => d.isActive || d.id === member.doctorId);

  return (
    <li className="flex flex-col gap-3 rounded-xl border border-slate-200 p-4">
      {mode === 'edit' ? (
        <form onSubmit={saveEdit} className="flex flex-col gap-4" noValidate>
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField
              id={`e-${member.id}-name`}
              label="Name"
              value={draft.name}
              onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
              error={errors.name}
            />
            {!isSelf && (
              <RoleFields
                idPrefix={`e-${member.id}`}
                role={draft.role}
                doctorId={draft.doctorId}
                doctors={choosable}
                onRole={(role) => setDraft((d) => ({ ...d, role }))}
                onDoctor={(doctorId) => setDraft((d) => ({ ...d, doctorId }))}
                errors={errors}
              />
            )}
          </div>
          <div className="flex flex-wrap gap-3">
            <Button type="submit" disabled={busy}>
              {busy ? 'Saving…' : 'Save'}
            </Button>
            <Button variant="secondary" onClick={() => setMode('view')} disabled={busy}>
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-xl font-bold">
              {member.name}
              {isSelf && <span className="font-normal text-slate-500"> (you)</span>}
            </h2>
            <span className="rounded-full bg-slate-100 px-3 py-1 text-sm font-semibold text-slate-700">
              {ROLE_LABELS[member.role]}
              {member.doctorName ? ` · ${member.doctorName}` : ''}
            </span>
            {!member.isActive && (
              <span className="rounded-full bg-rose-100 px-3 py-1 text-sm font-semibold text-rose-900">
                Deactivated
              </span>
            )}
          </div>
          <p className="break-all text-base text-slate-600">{member.email}</p>
        </>
      )}

      {mode === 'password' && (
        <form onSubmit={savePassword} className="flex flex-col gap-3" noValidate>
          <TextField
            id={`p-${member.id}`}
            label={`New password for ${member.name}`}
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            error={errors.password}
          />
          <div className="flex flex-wrap gap-3">
            <Button type="submit" disabled={busy}>
              {busy ? 'Saving…' : 'Set password'}
            </Button>
            <Button variant="secondary" onClick={() => setMode('view')} disabled={busy}>
              Cancel
            </Button>
          </div>
        </form>
      )}

      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      {mode === 'view' && (
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => setMode('edit')} disabled={busy}>
            Edit
          </Button>
          {!isSelf && (
            <>
              <Button variant="secondary" onClick={() => setMode('password')} disabled={busy}>
                Reset password
              </Button>
              <Button
                variant="secondary"
                // Deactivating logs them out at once: ask first. Reactivating is harmless.
                onClick={() => (member.isActive ? setAskDeactivate(true) : void toggleActive())}
                disabled={busy}
              >
                {member.isActive ? 'Deactivate' : 'Reactivate'}
              </Button>
            </>
          )}
        </div>
      )}

      <ConfirmDialog
        open={askDeactivate}
        title={`Deactivate ${member.name}?`}
        confirmLabel="Deactivate"
        onCancel={() => setAskDeactivate(false)}
        onConfirm={() => {
          setAskDeactivate(false);
          void toggleActive();
        }}
      >
        <p>They are logged out everywhere at once and can’t log in until you reactivate them.</p>
      </ConfirmDialog>
    </li>
  );
}

/** /admin/staff (D-36): the owner manages reception and doctor logins. */
export function StaffAdmin() {
  const { me, error: meError } = useMe();
  const [staff, setStaff] = useState<StaffMember[] | null>(null);
  const [doctors, setDoctors] = useState<StaffDoctor[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    if (!me) return;
    let cancelled = false;
    Promise.all([api<StaffListResponse>('/staff'), api<{ doctors: StaffDoctor[] }>('/doctors')])
      .then(([s, d]) => {
        if (cancelled) return;
        setStaff(s.staff);
        setDoctors(d.doctors);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 403) {
          setLoadError('Only the clinic owner can manage staff accounts.');
        } else setLoadError(message(err, 'Could not load staff.'));
      });
    return () => {
      cancelled = true;
    };
  }, [me]);

  const error = meError ?? loadError;
  if (error) {
    return (
      <main className="mx-auto w-full max-w-3xl p-6">
        <Alert>{error}</Alert>
      </main>
    );
  }
  if (!me || !staff) return <main className="p-6 text-lg text-slate-500">Loading…</main>;

  const linked = new Set(staff.map((s) => s.doctorId).filter(Boolean));
  const freeDoctors = doctors.filter((d) => d.isActive && !linked.has(d.id));
  const replace = (m: StaffMember) => setStaff((list) => list!.map((s) => (s.id === m.id ? m : s)));

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-6 p-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold">Staff</h1>
          <p className="mt-1 text-lg text-slate-600">Logins for reception and doctors.</p>
        </div>
        {!adding && <Button onClick={() => setAdding(true)}>Add account</Button>}
      </div>

      {adding && (
        <section className="rounded-xl border border-teal-700 p-4" aria-labelledby="add-heading">
          <h2 id="add-heading" className="mb-4 text-xl font-bold">
            Add an account
          </h2>
          <AddStaffForm
            doctors={freeDoctors}
            onCancel={() => setAdding(false)}
            onAdded={(m) => {
              setStaff((list) => [...(list ?? []), m]);
              setAdding(false);
            }}
          />
        </section>
      )}

      <ul className="flex flex-col gap-3">
        {staff.map((m) => (
          <StaffRow
            key={m.id}
            member={m}
            isSelf={m.id === me.id}
            doctors={doctors.filter((d) => !linked.has(d.id) || d.id === m.doctorId)}
            onChanged={replace}
          />
        ))}
      </ul>
    </main>
  );
}
