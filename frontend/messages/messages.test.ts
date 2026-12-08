import {
  isArgumentElement,
  isNumberElement,
  isPluralElement,
  isSelectElement,
  isTagElement,
  type MessageFormatElement,
  parse,
} from '@formatjs/icu-messageformat-parser';
import { IntlMessageFormat } from 'intl-messageformat';
import { describe, expect, it } from 'vitest';
import en from './en.json';
import hi from './hi.json';
import te from './te.json';

/**
 * Translations stay in step with English (D-47): same keys, same placeholders, every message
 * parses and renders. A missing key would show the key itself to a patient.
 */
type Tree = { [key: string]: string | Tree };

function flatten(tree: Tree, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(tree)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'string') out[path] = value;
    else Object.assign(out, flatten(value, path));
  }
  return out;
}

/** `{name}`, `{count, plural, …}`, `<b>` — everything a translation must keep. */
function placeholders(message: string): string[] {
  const found = new Set<string>();
  const walk = (elements: MessageFormatElement[]) => {
    for (const el of elements) {
      if (isArgumentElement(el) || isNumberElement(el)) found.add(el.value);
      if (isPluralElement(el) || isSelectElement(el)) {
        found.add(el.value);
        for (const option of Object.values(el.options)) walk(option.value);
      }
      if (isTagElement(el)) {
        found.add(`<${el.value}>`);
        walk(el.children);
      }
    }
  };
  walk(parse(message));
  return [...found].sort();
}

/** Sample values: every argument any message uses. */
const VALUES = {
  count: 2,
  low: 10,
  high: 15,
  doctor: 'Dr. Rao',
  opensAt: '9:00 am',
  startsAt: '10:00 am',
  next: 'Fri 4 Dec, 10:00 am',
  day: 'tomorrow',
  max: 3,
  reason: 'WRONG_CODE',
  time: '10:30 am',
  when: 'Fri 4 Dec, 10:00 am',
  phone: '98xxxxx123',
  seconds: 30,
  date: 'Friday 4 Dec',
  minutes: 8,
  tokenNo: 12,
  kind: 'booking',
  clinic: 'Sunrise Clinic',
  onTheDay: 'yes',
  b: (chunks: unknown) => chunks,
};

const english = flatten(en);

describe.each([
  ['te', te],
  ['hi', hi],
  ['en', en],
] as const)('%s messages', (locale, messages) => {
  const flat = flatten(messages);

  it('has exactly the English keys', () => {
    expect(Object.keys(flat).sort()).toEqual(Object.keys(english).sort());
  });

  it.each(Object.keys(english))('%s: same placeholders, parses and renders', (key) => {
    const message = flat[key]!;
    expect(placeholders(message)).toEqual(placeholders(english[key]!));
    const out = new IntlMessageFormat(message, locale).format(VALUES);
    expect(String(out)).not.toBe('');
  });
});
