'use client';

import { type Locale, LOCALE_COOKIE, LOCALE_NAMES, LOCALES } from '@clinicq/shared/locales';
import { useRouter } from 'next/navigation';
import { useTransition } from 'react';

const ONE_YEAR_SEC = 365 * 24 * 60 * 60;

/** Same cookie `?lang=` sets in proxy.ts; read by src/i18n/request.ts (D-47). */
function rememberLocale(locale: Locale) {
  document.cookie = `${LOCALE_COOKIE}=${locale}; path=/; max-age=${ONE_YEAR_SEC}; samesite=lax`;
}

/**
 * English · తెలుగు · हिन्दी (D-47). Each name in its own script so anyone finds theirs. The choice
 * goes in a cookie and the page re-renders on the server; what was typed in a form stays.
 */
export function LanguageSwitcher({ current, label }: { current: Locale; label: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  function choose(locale: Locale) {
    if (locale === current) return;
    rememberLocale(locale);
    startTransition(() => router.refresh());
  }

  return (
    <nav aria-label={label} className="-mt-3 flex justify-end gap-1" aria-busy={pending}>
      {LOCALES.map((locale) => (
        <button
          key={locale}
          type="button"
          lang={locale}
          aria-pressed={locale === current}
          onClick={() => choose(locale)}
          className="min-h-12 rounded-lg px-3 text-base text-teal-800 underline-offset-4 hover:underline aria-pressed:font-semibold aria-pressed:text-slate-900 aria-pressed:no-underline"
        >
          {LOCALE_NAMES[locale]}
        </button>
      ))}
    </nav>
  );
}
