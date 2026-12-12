'use client';

import { type AuthResponse, LoginInput } from '@clinicq/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { Alert, Button, TextField } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { type FieldErrors, fieldErrors } from '@/lib/forms';

export function LoginForm() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (submitting) return;
    const parsed = LoginInput.safeParse({ email, password });
    if (!parsed.success) {
      setErrors(fieldErrors(parsed.error));
      return;
    }
    setErrors({});
    setFormError(null);
    setSubmitting(true);
    try {
      const { staff } = await api<AuthResponse>('/auth/login', {
        method: 'POST',
        body: parsed.data,
      });
      // A doctor's own screen is the doctor view; desk roles start on the panel (D-51).
      router.replace(staff.role === 'DOCTOR' ? '/doctor' : '/panel');
      // cacheComponents keeps this page alive (Activity); after logout it would come back
      // still "submitting" with the password filled in.
      setPassword('');
      setSubmitting(false);
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : 'Could not log in. Try again.');
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
      <TextField
        id="email"
        label="Email"
        type="email"
        autoComplete="username"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        error={errors.email}
      />
      <TextField
        id="password"
        label="Password"
        type="password"
        autoComplete="current-password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        error={errors.password}
      />
      {formError && <Alert>{formError}</Alert>}
      <Button type="submit" disabled={submitting}>
        {submitting ? 'Logging in…' : 'Log in'}
      </Button>
    </form>
  );
}
