'use client';

import type { BookingDay } from '@clinicq/shared';
import { useLocale, useTranslations } from 'next-intl';
import { ApiError } from './api';
import { formatDayTime, formatTime } from './format';

/** What the page knows that an error message needs (the API sends English text, D-47). */
export interface ErrorContext {
  doctor?: string;
  day?: BookingDay;
  /** MAX_ACTIVE_TOKENS_PER_PHONE, passed in by pages that already load the schemas. */
  maxPerPhone?: number;
}

type Details = { reason?: string; opensAt?: string; sessionStart?: string; nextOpenAt?: string };

/**
 * An API error in the page's language: known codes are translated (with their `details`), the
 * rest falls back to the server's English message (D-47).
 */
export function useErrorText() {
  const t = useTranslations('Errors');
  const common = useTranslations('Common');
  const locale = useLocale();

  return (err: unknown, ctx: ErrorContext = {}): string => {
    if (!(err instanceof ApiError)) return common('somethingWrong');
    const d = (err.details ?? {}) as Details;
    const day = ctx.day ?? 'today';
    const doctor = ctx.doctor;
    switch (err.code) {
      case 'NETWORK_ERROR':
      case 'NOT_FOUND':
      case 'INVALID_STATE':
      case 'RATE_LIMITED':
      case 'OTP_UNAVAILABLE':
      case 'OTP_SEND_FAILED':
      case 'OTP_REQUIRED':
        return t(err.code);
      case 'OTP_INVALID':
        return t('OTP_INVALID', { reason: d.reason ?? 'other' });
      case 'QUEUE_FULL':
        return t('QUEUE_FULL', { day });
      case 'PHONE_LIMIT':
        return ctx.maxPerPhone ? t('PHONE_LIMIT', { max: ctx.maxPerPhone, day }) : err.message;
    }
    if (!doctor) return err.message;
    switch (err.code) {
      case 'DOCTOR_UNAVAILABLE':
        return t('DOCTOR_UNAVAILABLE', { doctor });
      case 'QUEUE_CLOSED':
        return t('QUEUE_CLOSED', { doctor, day });
      case 'OUTSIDE_HOURS':
        if (d.reason === 'TOO_EARLY' && d.opensAt && d.sessionStart) {
          return t('OUTSIDE_HOURS_TOO_EARLY', {
            doctor,
            opensAt: formatTime(d.opensAt, locale),
            startsAt: formatTime(d.sessionStart, locale),
          });
        }
        if (d.reason === 'CLOSED' && d.nextOpenAt) {
          return t('OUTSIDE_HOURS_CLOSED', { doctor, next: formatDayTime(d.nextOpenAt, locale) });
        }
        if (d.reason === 'NO_HOURS') return t('OUTSIDE_HOURS_NO_HOURS', { doctor });
        if (d.reason === 'NO_SESSION') return t('OUTSIDE_HOURS_NO_SESSION', { doctor });
    }
    return err.message;
  };
}
