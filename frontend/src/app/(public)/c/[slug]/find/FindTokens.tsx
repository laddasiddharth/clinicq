'use client';

import { type FindTokensResponse, PhoneSchema, type TokenView } from '@clinicq/shared';
import Link from 'next/link';
import { type FormEvent, useState } from 'react';
import { Alert, Button, TextField } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { CodeStep, type CodeRequest, requestCode } from '../CodeStep';

const STATUS_LABEL: Partial<Record<TokenView['status'], string>> = {
  WAITING: 'Waiting',
  CALLED: 'Your turn now',
  SKIPPED: 'Missed — speak to reception',
};

/**
 * "Find my token" (Phase 3.4, D-33): phone → SMS code → today's active tokens at this clinic
 * and tomorrow's bookings (D-40),
 * each linking to its live page. Always needs the code, even when taking a token doesn't.
 */
export function FindTokens({ slug }: { slug: string }) {
  const [phone, setPhone] = useState('');
  const [phoneError, setPhoneError] = useState<string | undefined>();
  const [formError, setFormError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [codeRequest, setCodeRequest] = useState<CodeRequest | null>(null);
  const [tokens, setTokens] = useState<TokenView[] | null>(null);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (sending) return;
    const parsed = PhoneSchema.safeParse(phone);
    if (!parsed.success) {
      setPhoneError(parsed.error.issues[0]?.message ?? 'Enter a valid 10-digit mobile number');
      return;
    }
    setPhoneError(undefined);
    setFormError(null);
    setSending(true);
    try {
      setCodeRequest(await requestCode(parsed.data));
    } catch (err) {
      setFormError(
        err instanceof ApiError ? err.message : 'Could not send the code. Please try again.',
      );
    } finally {
      setSending(false);
    }
  }

  if (tokens) {
    return (
      <section className="flex flex-col gap-4">
        <h2 className="text-xl font-semibold">Your tokens</h2>
        {tokens.length === 0 ? (
          <Alert tone="info">No active tokens or bookings for this number.</Alert>
        ) : (
          <ul className="flex flex-col gap-3">
            {tokens.map((t) => (
              <li key={t.id}>
                <Link
                  href={`/t/${t.id}`}
                  className="flex min-h-12 items-center gap-4 rounded-xl border border-slate-300 p-4 hover:border-teal-700"
                >
                  <span className="text-4xl font-bold tabular-nums">
                    {t.isPriority ? 'E' : t.tokenNo}
                  </span>
                  <span className="flex flex-col">
                    <span className="text-xl font-semibold">{t.patientName}</span>
                    <span className="text-slate-600">
                      {t.doctor.name} ·{' '}
                      {t.isFuture
                        ? `Booked for ${formatDate(t.date)}`
                        : (STATUS_LABEL[t.status] ?? t.status)}
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        <Link href={`/c/${slug}`} className="min-h-12 text-teal-800 underline">
          Take a new token
        </Link>
      </section>
    );
  }

  if (codeRequest) {
    return (
      <CodeStep
        request={codeRequest}
        onResent={setCodeRequest}
        onBack={() => setCodeRequest(null)}
        submitText="Verify and show my tokens"
        busyText="Finding your tokens…"
        onVerified={async ({ otpTicket }) => {
          try {
            const res = await api<FindTokensResponse>(
              `/public/clinics/${encodeURIComponent(slug)}/find-tokens`,
              { method: 'POST', body: { otpTicket } },
            );
            setTokens(res.tokens);
          } catch (err) {
            setCodeRequest(null);
            setFormError(
              err instanceof ApiError ? err.message : 'Something went wrong. Please try again.',
            );
          }
        }}
      />
    );
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
      <p className="text-slate-700">
        Lost the link to your token? Enter the mobile number you used. We&apos;ll send a code to
        check it&apos;s yours.
      </p>
      <TextField
        id="findPhone"
        label="Mobile number"
        type="tel"
        inputMode="tel"
        autoComplete="tel"
        placeholder="98765 43210"
        value={phone}
        onChange={(e) => setPhone(e.target.value)}
        error={phoneError}
      />
      {formError && <Alert>{formError}</Alert>}
      <Button type="submit" disabled={sending}>
        {sending ? 'Sending code…' : 'Send code'}
      </Button>
      <Link href={`/c/${slug}`} className="min-h-12 text-teal-800 underline">
        Back to the clinic
      </Link>
    </form>
  );
}
