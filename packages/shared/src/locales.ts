/**
 * Languages of the patient pages, the TV and Telegram alerts (5.3, D-47). No zod here: client
 * pages import this file through `@clinicq/shared/locales` without pulling in the schemas.
 */
export const LOCALES = ['en', 'te', 'hi'] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = 'en';

/** Cookie that remembers the patient's choice (D-47). */
export const LOCALE_COOKIE = 'cq_lang';

/** Each language in its own script, for the switcher. */
export const LOCALE_NAMES: Record<Locale, string> = { en: 'English', te: 'తెలుగు', hi: 'हिन्दी' };

export function isLocale(value: unknown): value is Locale {
  return typeof value === 'string' && (LOCALES as readonly string[]).includes(value);
}

/** Best supported language in an `Accept-Language` header (`te-IN,te;q=0.9,en;q=0.8` → te). */
export function matchAcceptLanguage(header: string | null | undefined): Locale {
  if (!header) return DEFAULT_LOCALE;
  let best: { locale: Locale; q: number } | null = null;
  for (const part of header.split(',')) {
    const [tag = '', ...params] = part.trim().split(';');
    const base = tag.trim().toLowerCase().split('-')[0];
    if (!isLocale(base)) continue;
    const qParam = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
    const q = qParam ? Number(qParam.slice(2)) : 1;
    if (!(q > 0)) continue;
    if (!best || q > best.q) best = { locale: base, q };
  }
  return best?.locale ?? DEFAULT_LOCALE;
}
