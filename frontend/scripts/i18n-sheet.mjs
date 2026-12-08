// Translation review sheet (5.3.2, D-47): every patient-facing message in English, Telugu and
// Hindi, one row each, for a native speaker to check. Opens in Excel / Google Sheets.
//   npm -w frontend run i18n:sheet [-- out.csv]     (default: frontend/translations-review.csv)
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path) => JSON.parse(readFileSync(resolve(root, path), 'utf8'));

const WHERE = {
  Common: 'Several pages',
  Connection: 'Connection banner',
  Errors: 'Error messages',
  Fields: 'Form errors',
  Clinic: 'Take a token page',
  Code: 'SMS code step',
  Find: 'Find my token page',
  Token: 'My token page',
  Display: 'Waiting-room TV',
  Telegram: 'Telegram messages',
};

function flatten(tree, prefix = '') {
  return Object.entries(tree).flatMap(([key, value]) =>
    typeof value === 'string'
      ? [[prefix ? `${prefix}.${key}` : key, value]]
      : flatten(value, prefix ? `${prefix}.${key}` : key),
  );
}

const pages = {
  en: read('messages/en.json'),
  te: read('messages/te.json'),
  hi: read('messages/hi.json'),
};
const telegram = read('../backend/src/notifications/telegram.messages.json');
const sources = [
  ...flatten(pages.en).map(([key]) => [
    key,
    (l) => flatten(pages[l]).find(([k]) => k === key)?.[1],
  ]),
  ...Object.keys(telegram.en).map((key) => [`Telegram.${key}`, (l) => telegram[l][key]]),
];

const cell = (s) => `"${String(s ?? '').replaceAll('"', '""')}"`;
const rows = [
  ['Where', 'Key', 'English', 'Telugu', 'Hindi', 'Telugu OK? / fix', 'Hindi OK? / fix'],
  ...sources.map(([key, get]) => [
    WHERE[key.split('.')[0]] ?? '',
    key,
    get('en'),
    get('te'),
    get('hi'),
    '',
    '',
  ]),
];
const out = resolve(process.cwd(), process.argv[2] ?? 'translations-review.csv');
// BOM so Excel opens it as UTF-8 (Telugu and Hindi script).
writeFileSync(out, '﻿' + rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n');
console.log(`${rows.length - 1} messages → ${out}`);
console.log(
  'Keep {name} placeholders and the keywords plural, select, one, other, tomorrow, … as they are; ' +
    'translate the sentences, including those inside {…}.',
);
