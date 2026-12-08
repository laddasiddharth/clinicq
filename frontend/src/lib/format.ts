import type { Locale } from '@clinicq/shared/locales';

/** Clinics are in India for now; payloads carry instants, the page shows clinic-local times. */
export const CLINIC_TZ = 'Asia/Kolkata';

/** Indian conventions in the page's language (D-47): `te-IN`, `hi-IN`, `en-IN`. */
const intl = (locale: Locale) => `${locale}-IN`;

/** "10:30 am" in clinic time. */
export function formatTime(iso: string, locale: Locale = 'en'): string {
  return new Date(iso).toLocaleTimeString(intl(locale), {
    hour: 'numeric',
    minute: '2-digit',
    timeZone: CLINIC_TZ,
  });
}

/** "Fri 4 Dec, 10:00 am" in clinic time. */
export function formatDayTime(iso: string, locale: Locale = 'en'): string {
  return new Date(iso).toLocaleString(intl(locale), {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: CLINIC_TZ,
  });
}

/** "Friday 4 Dec" for a clinic-local date "yyyy-MM-dd" (a token's day, D-40). */
export function formatDate(ymd: string, locale: Locale = 'en'): string {
  return new Date(`${ymd}T00:00:00Z`).toLocaleDateString(intl(locale), {
    weekday: 'long',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
}
