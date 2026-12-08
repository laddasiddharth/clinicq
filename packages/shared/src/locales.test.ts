import { describe, expect, it } from 'vitest';
import { isLocale, matchAcceptLanguage } from './locales';

describe('locales (D-47)', () => {
  it('isLocale', () => {
    expect(isLocale('te')).toBe(true);
    expect(isLocale('hi')).toBe(true);
    expect(isLocale('fr')).toBe(false);
    expect(isLocale(undefined)).toBe(false);
  });

  it.each([
    ['te-IN,te;q=0.9,en-US;q=0.8,en;q=0.7', 'te'],
    ['hi-IN', 'hi'],
    ['en-IN,en;q=0.9,te;q=0.8', 'en'],
    ['fr-FR,hi;q=0.5', 'hi'],
    ['en;q=0.5,te;q=0.9', 'te'], // by weight, not order
    ['TE', 'te'],
    ['fr-FR,de', 'en'],
    ['te;q=0', 'en'], // q=0 means "not this one"
    ['*', 'en'],
    ['', 'en'],
    [null, 'en'],
  ])('%s → %s', (header, locale) => {
    expect(matchAcceptLanguage(header)).toBe(locale);
  });
});
