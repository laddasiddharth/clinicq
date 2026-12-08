import { isLocale, type Locale, LOCALE_COOKIE, matchAcceptLanguage } from '@clinicq/shared/locales';
import { getRequestConfig } from 'next-intl/server';
import { cookies, headers } from 'next/headers';
import { CLINIC_TZ } from '@/lib/format';

/**
 * Patient pages and the TV only (D-47). The patient's choice (cookie, set by the switcher or by
 * `?lang=` in proxy.ts) wins; otherwise the phone's language; otherwise English. Runtime data, so
 * every page reads it inside its `<Suspense>` content, never in the static shell.
 */
export async function requestLocale(): Promise<Locale> {
  const chosen = (await cookies()).get(LOCALE_COOKIE)?.value;
  if (isLocale(chosen)) return chosen;
  return matchAcceptLanguage((await headers()).get('accept-language'));
}

export default getRequestConfig(async () => {
  const locale = await requestLocale();
  return {
    locale,
    messages: (await import(`../../messages/${locale}.json`)).default,
    timeZone: CLINIC_TZ,
  };
});
