import { LOCALES } from '@clinicq/shared';
import { describe, expect, it } from 'vitest';
import messages from './telegram.messages.json';
import { allLanguages, telegramText } from './telegramText';

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe('Telegram text (D-47)', () => {
  it.each(LOCALES)('%s has the English keys and placeholders', (locale) => {
    const en: Record<string, string> = messages.en;
    const local: Record<string, string> = messages[locale];
    expect(Object.keys(local).sort()).toEqual(Object.keys(en).sort());
    for (const key of Object.keys(en)) {
      expect(placeholders(local[key]!), `${locale}.${key}`).toEqual(placeholders(en[key]!));
    }
  });

  it('fills values and falls back to English', () => {
    const te = telegramText('te');
    expect(te.almostTurn(te.who(7, 'Dr. Rao'), 'https://x/t/1')).toBe(
      'టోకెన్ 7, Dr. Rao: మీ వంతు దగ్గరపడింది. దయచేసి గది దగ్గరకు రండి. https://x/t/1',
    );
    expect(telegramText('fr').inactive(3)).toBe(
      'Token 3 is no longer active, so there is nothing to alert you about.',
    );
    expect(allLanguages((t) => t.stopped).split('\n\n')).toHaveLength(3);
  });
});
