'use client';

import {
  type BookingDay,
  CreateTokenInput,
  type IssueTokenResponse,
  MAX_ACTIVE_TOKENS_PER_PHONE,
  normalizePhone,
  type PublicDoctor,
} from '@clinicq/shared';
import type { Locale } from '@clinicq/shared/locales';
import { useLocale, useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { Alert, Button, TextField } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useErrorText } from '@/lib/errorText';
import { formatDayTime, formatTime } from '@/lib/format';
import { type FieldErrors } from '@/lib/forms';
import { CodeStep, type CodeRequest, requestCode } from './CodeStep';

/** A verified phone (D-32): reusable for more names until shortly before it expires. */
interface Ticket {
  phone: string;
  otpTicket: string;
  expiresAt: number;
}
const TICKET_MARGIN_MS = 30_000;

/** Still good for one more token (checked when submitting, not while rendering). */
const ticketValid = (t: Ticket) => t.expiresAt - TICKET_MARGIN_MS > Date.now();
const expiresAt = (inSec: number) => Date.now() + inSec * 1000;

/** The days a patient can take or book a token with this doctor (D-40). */
function daysFor(d: PublicDoctor): BookingDay[] {
  const days: BookingDay[] = [];
  if ((d.isOpenNow || d.closedReason === 'TOO_EARLY') && !d.todayFull) days.push('today');
  if (canBookTomorrow(d)) days.push('tomorrow');
  return days;
}

/** Has a session tomorrow with numbers left (D-40, D-52). */
const canBookTomorrow = (d: PublicDoctor) => d.tomorrowStartsAt !== null && !d.tomorrowFull;

type T = ReturnType<typeof useTranslations<'Clinic'>>;

/** One line under the doctor's name in the list. */
function statusText(d: PublicDoctor, t: T, locale: Locale): string {
  // Full today: say so before the patient fills in the form (D-52).
  if (d.todayFull && (d.isOpenNow || d.closedReason === 'TOO_EARLY')) {
    return canBookTomorrow(d)
      ? t('fullTodayBookTomorrow', { time: formatTime(d.tomorrowStartsAt!, locale) })
      : t('fullToday');
  }
  if (d.isOpenNow) return t('waitingCount', { count: d.waitingCount });
  switch (d.closedReason) {
    case 'TOO_EARLY':
      return d.nextOpenAt
        ? t('startsAtBookLater', { time: formatTime(d.nextOpenAt, locale) })
        : t('bookLaterToday');
    case 'CLOSED':
      if (canBookTomorrow(d) && d.tomorrowStartsAt) {
        return t('doneBookTomorrow', { time: formatTime(d.tomorrowStartsAt, locale) });
      }
      return d.nextOpenAt
        ? t('doneNext', { when: formatDayTime(d.nextOpenAt, locale) })
        : t('doneForToday');
    case 'NO_HOURS':
      return t('notOnline');
    default:
      return '';
  }
}

/** "Today" / "Tomorrow" choice: when it is and, for today, how busy. */
function dayDetail(d: PublicDoctor, day: BookingDay, t: T, locale: Locale): string {
  if (day === 'tomorrow') {
    return d.tomorrowStartsAt
      ? t('startsWhen', { when: formatDayTime(d.tomorrowStartsAt, locale) })
      : '';
  }
  if (d.isOpenNow) return t('nowWaiting', { count: d.waitingCount });
  return d.nextOpenAt
    ? t('laterTodayStarts', { time: formatTime(d.nextOpenAt, locale) })
    : t('laterToday');
}

/**
 * Step 1: pick a doctor (open now, or bookable for later today / tomorrow, D-40). Step 2: the
 * day when there's a choice, name + phone. Step 3 (when the clinic requires OTP): the SMS
 * code. Then the token → /t/[id]. A verified phone stays verified for 10 min, so a second family
 * member doesn't need another code (D-32).
 */
export function TakeTokenForm({
  doctors,
  otpRequired,
}: {
  doctors: PublicDoctor[];
  otpRequired: boolean;
}) {
  const router = useRouter();
  const t = useTranslations('Clinic');
  const tf = useTranslations('Fields');
  const locale = useLocale();
  const errorText = useErrorText();
  const selectable = doctors.filter((d) => daysFor(d).length > 0);
  const [doctorId, setDoctorId] = useState<string | null>(
    selectable.length === 1 ? selectable[0]!.id : null,
  );
  const [pickedDay, setPickedDay] = useState<BookingDay | null>(null);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [codeRequest, setCodeRequest] = useState<CodeRequest | null>(null);
  const [ticket, setTicket] = useState<Ticket | null>(null);

  if (doctors.length === 0) {
    return <Alert tone="info">{t('noDoctors')}</Alert>;
  }

  const doctor = doctors.find((d) => d.id === doctorId);
  const days = doctor ? daysFor(doctor) : [];
  const day: BookingDay = pickedDay && days.includes(pickedDay) ? pickedDay : (days[0] ?? 'today');
  /** Taking a token for now, or booking ahead (later today / tomorrow). */
  const action =
    day === 'tomorrow'
      ? 'bookTomorrow'
      : doctor && !doctor.isOpenNow
        ? 'bookLaterTodayAction'
        : 'getToken';
  const busyText = action === 'getToken' ? t('gettingToken') : t('booking');
  const errorContext = { doctor: doctor?.name, day, maxPerPhone: MAX_ACTIVE_TOKENS_PER_PHONE };

  /** Take the token; on success go to the live token page. */
  async function takeToken(otpTicket: string | undefined) {
    if (!doctor) return;
    try {
      const res = await api<IssueTokenResponse>(`/public/doctors/${doctor.id}/tokens`, {
        method: 'POST',
        body: { patientName: name, patientPhone: phone, otpTicket, day, lang: locale },
      });
      router.push(`/t/${res.token.id}`);
      // cacheComponents keeps this page alive (Activity); Back would show it still "submitting".
      setName('');
      setPhone('');
      setCodeRequest(null);
      setSubmitting(false);
    } catch (err) {
      if (err instanceof ApiError && (err.code === 'OTP_REQUIRED' || err.code === 'OTP_INVALID')) {
        setTicket(null);
      }
      setCodeRequest(null);
      setFormError(errorText(err, errorContext));
      setSubmitting(false);
    }
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!doctor || submitting) return;
    const parsed = CreateTokenInput.safeParse({ patientName: name, patientPhone: phone });
    if (!parsed.success) {
      // One translated line per field; the schema's messages are English (D-47).
      const fields = new Set(parsed.error.issues.map((i) => String(i.path[0])));
      const next: FieldErrors = {};
      if (fields.has('patientName')) next.patientName = tf('name');
      if (fields.has('patientPhone')) next.patientPhone = tf('phone');
      setErrors(next);
      return;
    }
    setErrors({});
    setFormError(null);
    setSubmitting(true);

    if (!otpRequired) return takeToken(undefined);
    const verifiedPhone = parsed.data.patientPhone;
    if (ticket?.phone === verifiedPhone && ticketValid(ticket)) {
      return takeToken(ticket.otpTicket);
    }
    try {
      setCodeRequest(await requestCode(verifiedPhone));
    } catch (err) {
      setFormError(errorText(err, errorContext));
    }
    setSubmitting(false);
  }

  /** The label promises a code unless this number was just verified (onSubmit checks expiry). */
  const needsCode = otpRequired && ticket?.phone !== normalizePhone(phone);

  if (doctor && codeRequest) {
    return (
      <CodeStep
        request={codeRequest}
        onResent={setCodeRequest}
        onBack={() => setCodeRequest(null)}
        busyText={busyText}
        onVerified={async (verified) => {
          const next = {
            phone: codeRequest.phone,
            otpTicket: verified.otpTicket,
            expiresAt: expiresAt(verified.expiresInSec),
          };
          setTicket(next);
          await takeToken(next.otpTicket);
        }}
      />
    );
  }

  if (!doctor) {
    return (
      <section className="flex flex-col gap-3">
        <h2 className="text-xl font-semibold">{t('chooseDoctor')}</h2>
        <ul className="flex flex-col gap-3">
          {doctors.map((d) => (
            <li key={d.id}>
              <button
                type="button"
                disabled={daysFor(d).length === 0}
                onClick={() => {
                  setDoctorId(d.id);
                  setPickedDay(null);
                }}
                className="flex min-h-12 w-full flex-col items-start gap-1 rounded-xl border border-slate-300 p-4 text-left hover:border-teal-700 disabled:cursor-not-allowed disabled:bg-slate-50 disabled:hover:border-slate-300"
              >
                <span className="text-xl font-semibold">{d.name}</span>
                {d.specialty && <span className="text-slate-600">{d.specialty}</span>}
                <span className={daysFor(d).length > 0 ? 'text-teal-800' : 'text-slate-500'}>
                  {statusText(d, t, locale)}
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
        {doctor.todayFull && days[0] === 'tomorrow' && (
          <p className="text-teal-900">{t('fullToday')}</p>
        )}
        {days.length === 1 && (
          <p className="text-teal-900">
            {day === 'tomorrow' ? t('tomorrowPrefix') : ''}
            {dayDetail(doctor, day, t, locale)}
          </p>
        )}
        {selectable.length > 1 && (
          <button
            type="button"
            onClick={() => {
              setDoctorId(null);
              setPickedDay(null);
            }}
            className="mt-1 min-h-12 text-teal-800 underline"
          >
            {t('changeDoctor')}
          </button>
        )}
      </div>

      {days.length > 1 && (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 text-lg font-semibold">{t('whichDay')}</legend>
          {days.map((d) => (
            <label
              key={d}
              className="flex min-h-12 cursor-pointer items-center gap-3 rounded-xl border border-slate-300 p-4 has-[:checked]:border-teal-700 has-[:checked]:bg-teal-50"
            >
              <input
                type="radio"
                name="day"
                value={d}
                checked={day === d}
                onChange={() => setPickedDay(d)}
                className="size-5 accent-teal-700"
              />
              <span className="flex flex-col">
                <span className="text-xl font-semibold">
                  {d === 'today' ? t('today') : t('tomorrow')}
                </span>
                <span className="text-slate-600">{dayDetail(doctor, d, t, locale)}</span>
              </span>
            </label>
          ))}
        </fieldset>
      )}

      <TextField
        id="patientName"
        label={t('patientName')}
        autoComplete="name"
        value={name}
        onChange={(e) => setName(e.target.value)}
        error={errors.patientName}
      />
      <TextField
        id="patientPhone"
        label={t('mobileNumber')}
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
        {submitting
          ? needsCode
            ? t('sendingCode')
            : busyText
          : needsCode
            ? t('sendCode')
            : t(action)}
      </Button>

      {/* The only bookable doctor is picked for the patient; still say why the others aren't. */}
      {selectable.length === 1 && doctors.length > 1 && (
        <section className="flex flex-col gap-2 border-t border-slate-200 pt-4">
          <h2 className="text-lg font-semibold">{t('otherDoctors')}</h2>
          <ul className="flex flex-col gap-2">
            {doctors
              .filter((d) => d.id !== doctor.id)
              .map((d) => (
                <li key={d.id} className="text-slate-600">
                  <span className="font-semibold text-slate-800">{d.name}</span>
                  {d.specialty && ` · ${d.specialty}`}
                  <br />
                  {statusText(d, t, locale)}
                </li>
              ))}
          </ul>
        </section>
      )}
    </form>
  );
}
