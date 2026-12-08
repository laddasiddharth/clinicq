import type { Locale } from '@clinicq/shared/locales';
import type messages from '../../messages/en.json';

// Message keys and arguments are type-checked against English (D-47).
declare module 'next-intl' {
  interface AppConfig {
    Locale: Locale;
    Messages: typeof messages;
  }
}
