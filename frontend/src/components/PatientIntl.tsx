import type { Messages } from 'next-intl';
import { NextIntlClientProvider } from 'next-intl';
import { getLocale, getMessages, getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { LanguageSwitcher } from './LanguageSwitcher';

/** Every client part needs these: connection banner, error lines, shared plurals. */
const ALWAYS = ['Common', 'Connection', 'Errors'] as const satisfies (keyof Messages)[];

/**
 * The language of a patient page or the TV (D-47). Call it inside the page's `<Suspense>`
 * content: the locale comes from the request. Client components get only the namespaces they
 * use, so a page doesn't download every translation.
 */
export async function PatientIntl({
  namespaces,
  switcher = true,
  className = 'flex flex-col gap-5',
  children,
}: {
  namespaces: (keyof Messages)[];
  /** The TV has no one to tap it: its language comes from `?lang=` (proxy.ts). */
  switcher?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const locale = await getLocale();
  const all = await getMessages();
  const picked = Object.fromEntries(
    [...new Set([...ALWAYS, ...namespaces])].map((ns) => [ns, all[ns]]),
  );
  const t = await getTranslations('Common');
  return (
    <div lang={locale} className={className}>
      {switcher && <LanguageSwitcher current={locale} label={t('language')} />}
      <NextIntlClientProvider messages={picked}>{children}</NextIntlClientProvider>
    </div>
  );
}
