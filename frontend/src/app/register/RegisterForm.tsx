'use client';

import {
  PASSWORD_MIN,
  RegisterClinicInput,
  type RegisterClinicResponse,
  slugify,
} from '@clinicq/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { Alert, Button, TextField } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { type FieldErrors, fieldErrors } from '@/lib/forms';

/** Host shown in front of the slug preview ("clinicq.app/c/…"). Inlined at build time. */
function linkHost(): string {
  try {
    return new URL(process.env.NEXT_PUBLIC_WEB_URL ?? '').host;
  } catch {
    return '';
  }
}

const empty = {
  clinicName: '',
  slug: '',
  address: '',
  phone: '',
  ownerName: '',
  email: '',
  password: '',
};

/** Clinic signup (Phase 4.1, D-35). On success the owner is logged in and lands on /admin. */
export function RegisterForm() {
  const router = useRouter();
  const [form, setForm] = useState(empty);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const set = (key: keyof typeof empty) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));

  const previewSlug =
    form.slug.trim().toLowerCase() || (form.clinicName.trim() ? slugify(form.clinicName) : '');

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (submitting) return;
    const parsed = RegisterClinicInput.safeParse({
      clinic: { name: form.clinicName, slug: form.slug, address: form.address, phone: form.phone },
      owner: { name: form.ownerName, email: form.email, password: form.password },
    });
    if (!parsed.success) {
      setErrors(fieldErrors(parsed.error));
      return;
    }
    setErrors({});
    setFormError(null);
    setSubmitting(true);
    try {
      await api<RegisterClinicResponse>('/clinics', { method: 'POST', body: parsed.data });
      router.replace('/admin');
      setForm(empty); // cacheComponents keeps this page alive; don't keep the password around
      setSubmitting(false);
    } catch (err) {
      setSubmitting(false);
      if (err instanceof ApiError && err.code === 'SLUG_TAKEN') {
        setErrors({ 'clinic.slug': err.message });
      } else if (err instanceof ApiError && err.code === 'EMAIL_TAKEN') {
        setErrors({ 'owner.email': err.message });
      } else {
        setFormError(err instanceof ApiError ? err.message : 'Could not register. Try again.');
      }
    }
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-6" noValidate>
      <fieldset className="flex flex-col gap-4">
        <legend className="mb-2 text-xl font-bold">Clinic</legend>
        <TextField
          id="clinic-name"
          label="Clinic name"
          autoComplete="organization"
          value={form.clinicName}
          onChange={set('clinicName')}
          error={errors['clinic.name']}
        />
        <div className="flex flex-col gap-1">
          <TextField
            id="clinic-slug"
            label="Patient link (optional)"
            placeholder={form.clinicName.trim() ? slugify(form.clinicName) : 'sunrise-clinic'}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            value={form.slug}
            onChange={set('slug')}
            error={errors['clinic.slug']}
          />
          {previewSlug && (
            <p className="text-base text-slate-600" aria-live="polite">
              Patients open{' '}
              <span className="font-mono text-slate-900">
                {linkHost()}/c/{previewSlug}
              </span>
              {!form.slug.trim() && ' (a number is added if it is taken)'}
            </p>
          )}
        </div>
        <TextField
          id="clinic-address"
          label="Address (optional)"
          autoComplete="street-address"
          value={form.address}
          onChange={set('address')}
          error={errors['clinic.address']}
        />
        <TextField
          id="clinic-phone"
          label="Clinic phone (optional)"
          type="tel"
          autoComplete="tel"
          value={form.phone}
          onChange={set('phone')}
          error={errors['clinic.phone']}
        />
      </fieldset>

      <fieldset className="flex flex-col gap-4">
        <legend className="mb-2 text-xl font-bold">Your owner account</legend>
        <TextField
          id="owner-name"
          label="Your name"
          autoComplete="name"
          value={form.ownerName}
          onChange={set('ownerName')}
          error={errors['owner.name']}
        />
        <TextField
          id="owner-email"
          label="Email"
          type="email"
          autoComplete="username"
          value={form.email}
          onChange={set('email')}
          error={errors['owner.email']}
        />
        <TextField
          id="owner-password"
          label={`Password (at least ${PASSWORD_MIN} characters)`}
          type="password"
          autoComplete="new-password"
          value={form.password}
          onChange={set('password')}
          error={errors['owner.password']}
        />
      </fieldset>

      {formError && <Alert>{formError}</Alert>}
      <Button type="submit" disabled={submitting}>
        {submitting ? 'Creating your clinic…' : 'Create clinic'}
      </Button>
    </form>
  );
}
