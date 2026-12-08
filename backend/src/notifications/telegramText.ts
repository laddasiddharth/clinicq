import { isLocale, LOCALES, type Locale } from '@clinicq/shared';
import messages from './telegram.messages.json';

/**
 * What the Telegram bot says, in the language the patient's page was in (`tokens.lang`, D-47).
 * The text lives in telegram.messages.json so the translation review sheet includes it
 * (`npm -w frontend run i18n:sheet`). Telegram has no length limit; SMS stays English
 * (templates.ts). Button names must match the token page's ("Get alerts on Telegram").
 */
type Key = keyof (typeof messages)['en'];

/** Put `{name}` values into a message. */
function fill(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    name in values ? String(values[name]) : match,
  );
}

export interface TelegramText {
  /** "Token 5, Dr. Rao" — the start of most replies. */
  who: (tokenNo: number, doctorName: string) => string;
  almostTurn: (who: string, link: string) => string;
  help: string;
  stopped: string;
  stoppedNone: string;
  notFound: string;
  inactive: (tokenNo: number) => string;
  called: (who: string) => string;
  missed: (who: string) => string;
  bookedTomorrow: (who: string) => string;
  linked: (who: string) => string;
}

function textFor(locale: Locale): TelegramText {
  const m: Record<Key, string> = messages[locale];
  return {
    who: (tokenNo, doctor) => fill(m.who, { tokenNo, doctor }),
    almostTurn: (who, link) => fill(m.almostTurn, { who, link }),
    help: m.help,
    stopped: m.stopped,
    stoppedNone: m.stoppedNone,
    notFound: m.notFound,
    inactive: (tokenNo) => fill(m.inactive, { tokenNo }),
    called: (who) => fill(m.called, { who }),
    missed: (who) => fill(m.missed, { who }),
    bookedTomorrow: (who) => fill(m.bookedTomorrow, { who }),
    linked: (who) => fill(m.linked, { who }),
  };
}

const TEXT = Object.fromEntries(LOCALES.map((l) => [l, textFor(l)])) as Record<
  Locale,
  TelegramText
>;

/** The bot's text in a token's language; anything unknown falls back to English. */
export function telegramText(lang: string | null | undefined): TelegramText {
  return TEXT[isLocale(lang) ? lang : 'en'];
}

/** The same line in every language, for replies with no token to go by. */
export function allLanguages(pick: (t: TelegramText) => string): string {
  return LOCALES.map((l) => pick(TEXT[l])).join('\n\n');
}
