'use client';

import { type StaffQueueSnapshot, WalkInInput, type WalkInResponse } from '@clinicq/shared';
import { type FormEvent, useEffect, useState } from 'react';
import { Alert, Button, TextField } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { type FieldErrors, fieldErrors } from '@/lib/forms';

/** How long the "Token N for …" confirmation stays. */
export const WALKIN_NOTICE_MS = 8_000;

/** Add a walk-in (F4). Phone optional; Priority puts them next (D-08). */
export function WalkInForm({
  doctorId,
  onAdded,
  disabled = false,
}: {
  doctorId: string;
  onAdded: (snapshot: StaffQueueSnapshot) => void;
  /** Offline (D-22): no new walk-ins until the connection is back. */
  disabled?: boolean;
}) {
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [isPriority, setIsPriority] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [result, setResult] = useState<{ text: string; tone: 'info' | 'error' } | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // "Token 22 for …" is only news for a moment: drop it after a few seconds. Errors stay.
  useEffect(() => {
    if (result?.tone !== 'info') return;
    const timer = setTimeout(() => setResult(null), WALKIN_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [result]);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (submitting || disabled) return;
    const input = { patientName: name, patientPhone: phone.trim() || undefined, isPriority };
    const parsed = WalkInInput.safeParse(input);
    if (!parsed.success) {
      setErrors(fieldErrors(parsed.error));
      return;
    }
    setErrors({});
    setResult(null);
    setSubmitting(true);
    try {
      const res = await api<WalkInResponse>(`/doctors/${doctorId}/tokens`, {
        method: 'POST',
        body: input,
      });
      onAdded(res.snapshot);
      const notes = [
        res.existing && 'already had a token',
        res.overLimit && "over today's limit",
      ].filter(Boolean);
      setResult({
        text: `Token ${res.token.tokenNo} for ${name.trim()}${notes.length ? ` (${notes.join(', ')})` : ''}.`,
        tone: 'info',
      });
      setName('');
      setPhone('');
      setIsPriority(false);
    } catch (err) {
      setResult({
        text: err instanceof ApiError ? err.message : 'Could not add the walk-in.',
        tone: 'error',
      });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form
      onSubmit={onSubmit}
      noValidate
      className="flex flex-col gap-3 rounded-2xl border border-slate-200 p-4"
    >
      <h2 className="text-lg font-semibold">Add walk-in</h2>
      <TextField
        id="walkin-name"
        label="Patient name"
        value={name}
        onChange={(e) => setName(e.target.value)}
        error={errors.patientName}
      />
      <TextField
        id="walkin-phone"
        label="Mobile (optional)"
        type="tel"
        inputMode="tel"
        value={phone}
        onChange={(e) => setPhone(e.target.value)}
        error={errors.patientPhone}
      />
      <label className="flex min-h-12 items-center gap-3">
        <input
          type="checkbox"
          checked={isPriority}
          onChange={(e) => setIsPriority(e.target.checked)}
          className="size-6 accent-rose-700"
        />
        <span>Priority (emergency — goes next)</span>
      </label>
      {result && <Alert tone={result.tone}>{result.text}</Alert>}
      <Button type="submit" disabled={submitting || disabled}>
        {submitting ? 'Adding…' : 'Add to queue'}
      </Button>
    </form>
  );
}
