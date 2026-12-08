'use client';

import {
  maskPhone,
  OTP_CODE_LENGTH,
  OtpVerifyInput,
  type OtpSendResponse,
  type OtpVerifyResponse,
} from '@clinicq/shared';
import { useTranslations } from 'next-intl';
import { type FormEvent, useEffect, useState } from 'react';
import { Alert, Button, TextField } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useErrorText } from '@/lib/errorText';

/** A code request in flight: what /public/otp/send answered, and when. */
export interface CodeRequest {
  phone: string;
  requestId: string;
  sentAt: number;
  resendAfterSec: number;
}

export async function requestCode(phone: string): Promise<CodeRequest> {
  const res = await api<OtpSendResponse>('/public/otp/send', { method: 'POST', body: { phone } });
  return {
    phone,
    requestId: res.requestId,
    sentAt: Date.now(),
    resendAfterSec: res.resendAfterSec,
  };
}

/** Seconds until "Resend code" is allowed, ticking once a second. */
function useCountdown(until: number) {
  const [left, setLeft] = useState(() => Math.max(0, Math.ceil((until - Date.now()) / 1000)));
  useEffect(() => {
    const tick = () => setLeft(Math.max(0, Math.ceil((until - Date.now()) / 1000)));
    const t = setInterval(tick, 1000);
    const first = setTimeout(tick, 0);
    return () => {
      clearInterval(t);
      clearTimeout(first);
    };
  }, [until]);
  return left;
}

/**
 * Step 3 of taking a token (Phase 3.3): enter the 6-digit SMS code. Verifying hands the ticket
 * back to the form, which takes the token. Resend after 30 s; "Change number" goes back.
 */
export function CodeStep({
  request,
  onResent,
  onVerified,
  onBack,
  busyText,
  submitText,
}: {
  request: CodeRequest;
  onResent: (r: CodeRequest) => void;
  onVerified: (ticket: OtpVerifyResponse) => Promise<void>;
  onBack: () => void;
  /** Shown on the button while the token is being taken after a good code. */
  busyText: string;
  /** Default: "Verify and get my token". */
  submitText?: string;
}) {
  const t = useTranslations('Code');
  const errorText = useErrorText();
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const left = useCountdown(request.sentAt + request.resendAfterSec * 1000);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const parsed = OtpVerifyInput.safeParse({ requestId: request.requestId, code });
    if (!parsed.success) {
      setError(t('enterCode'));
      return;
    }
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const ticket = await api<OtpVerifyResponse>('/public/otp/verify', {
        method: 'POST',
        body: parsed.data,
      });
      await onVerified(ticket);
    } catch (err) {
      setError(verifyError(err));
      setCode('');
    } finally {
      setBusy(false);
    }
  }

  function verifyError(err: unknown): string {
    const text = errorText(err);
    const left =
      err instanceof ApiError
        ? (err.details as { attemptsLeft?: number } | undefined)?.attemptsLeft
        : undefined;
    return left !== undefined && left > 0 ? `${text} ${t('triesLeft', { count: left })}` : text;
  }

  async function resend() {
    if (busy || left > 0) return;
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      onResent(await requestCode(request.phone));
      setCode('');
      setNotice(t('newCodeSent'));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
      <div>
        <h2 className="text-xl font-semibold">{t('title')}</h2>
        <p className="text-slate-700">
          {t.rich('sentTo', {
            phone: maskPhone(request.phone),
            b: (chunks) => <strong>{chunks}</strong>,
          })}
        </p>
      </div>

      <TextField
        id="otpCode"
        label={t('label')}
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]*"
        maxLength={OTP_CODE_LENGTH}
        autoFocus
        value={code}
        onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, OTP_CODE_LENGTH))}
      />

      {error && <Alert>{error}</Alert>}
      {notice && <Alert tone="info">{notice}</Alert>}

      <Button type="submit" disabled={busy || code.length !== OTP_CODE_LENGTH}>
        {busy ? busyText : (submitText ?? t('verifyAndGet'))}
      </Button>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={onBack}
          disabled={busy}
          className="min-h-12 text-teal-800 underline disabled:text-slate-400"
        >
          {t('changeNumber')}
        </button>
        <button
          type="button"
          onClick={resend}
          disabled={busy || left > 0}
          className="min-h-12 text-teal-800 underline disabled:text-slate-500 disabled:no-underline"
        >
          {left > 0 ? t('resendIn', { seconds: left }) : t('resend')}
        </button>
      </div>
    </form>
  );
}
