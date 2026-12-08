'use client';

import { type FindTokensResponse, PhoneSchema, type TokenView } from '@clinicq/shared';
import { useLocale, useTranslations } from 'next-intl';
import Link from 'next/link';
import { type FormEvent, useState } from 'react';
import { Alert, Button, TextField } from '@/components/ui';
import { api } from '@/lib/api';
import { useErrorText } from '@/lib/errorText';
import { formatDate } from '@/lib/format';
import { CodeStep, type CodeRequest, requestCode } from '../CodeStep';

/** Statuses a found token can have, with a label (D-33). */
const LABELLED = new Set<TokenView['status']>(['WAITING', 'CALLED', 'SKIPPED']);

/**
 * "Find my token" (Phase 3.4, D-33): phone → SMS code → today's active tokens at this clinic
 * and tomorrow's bookings (D-40),
 * each linking to its live page. Always needs the code, even when taking a token doesn't.
 */
export function FindTokens({ slug }: { slug: string }) {
  const t = useTranslations('Find');
  const tc = useTranslations('Clinic');
  const tf = useTranslations('Fields');
  const locale = useLocale();
  const errorText = useErrorText();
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
      setPhoneError(tf('phone'));
      return;
    }
    setPhoneError(undefined);
    setFormError(null);
    setSending(true);
    try {
      setCodeRequest(await requestCode(parsed.data));
    } catch (err) {
      setFormError(errorText(err));
    } finally {
      setSending(false);
    }
  }

  if (tokens) {
    return (
      <section className="flex flex-col gap-4">
        <h2 className="text-xl font-semibold">{t('yourTokens')}</h2>
        {tokens.length === 0 ? (
          <Alert tone="info">{t('none')}</Alert>
        ) : (
          <ul className="flex flex-col gap-3">
            {tokens.map((token) => (
              <li key={token.id}>
                <Link
                  href={`/t/${token.id}`}
                  className="flex min-h-12 items-center gap-4 rounded-xl border border-slate-300 p-4 hover:border-teal-700"
                >
                  <span className="text-4xl font-bold tabular-nums">
                    {token.isPriority ? 'E' : token.tokenNo}
                  </span>
                  <span className="flex flex-col">
                    <span className="text-xl font-semibold">{token.patientName}</span>
                    <span className="text-slate-600">
                      {token.doctor.name} ·{' '}
                      {token.isFuture
                        ? t('bookedFor', { date: formatDate(token.date, locale) })
                        : LABELLED.has(token.status)
                          ? t(`status.${token.status as 'WAITING' | 'CALLED' | 'SKIPPED'}`)
                          : token.status}
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        <Link href={`/c/${slug}`} className="min-h-12 text-teal-800 underline">
          {t('takeNew')}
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
        submitText={t('verifyAndShow')}
        busyText={t('finding')}
        onVerified={async ({ otpTicket }) => {
          try {
            const res = await api<FindTokensResponse>(
              `/public/clinics/${encodeURIComponent(slug)}/find-tokens`,
              { method: 'POST', body: { otpTicket } },
            );
            setTokens(res.tokens);
          } catch (err) {
            setCodeRequest(null);
            setFormError(errorText(err));
          }
        }}
      />
    );
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
      <p className="text-slate-700">{t('intro')}</p>
      <TextField
        id="findPhone"
        label={tc('mobileNumber')}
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
        {sending ? tc('sendingCode') : tc('sendCode')}
      </Button>
      <Link href={`/c/${slug}`} className="min-h-12 text-teal-800 underline">
        {t('backToClinic')}
      </Link>
    </form>
  );
}
