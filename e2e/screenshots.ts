/**
 * Landing-page screenshots (5.5): the patient's token page on a phone, the reception panel and
 * the waiting-room TV, from the demo clinic, saved as WebP in frontend/public/landing/.
 *
 * Needs both apps running in production mode on the default ports with the demo data:
 *   npm -w backend run db:seed:demo && npm run build
 *   node backend/dist/index.js  +  npm -w frontend start
 *   npm -w e2e run screenshots
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium, type Browser, type Page } from '@playwright/test';
import { DEMO_CLINIC_SLUG, DEMO_LOGINS, DEMO_PASSWORD } from '@clinicq/shared/demo';

const WEB = 'http://localhost:3000';
const OUT = new URL('../frontend/public/landing/', import.meta.url);
const QUALITY = 0.8;

const receptionEmail = DEMO_LOGINS.find((l) => l.role === 'RECEPTIONIST')!.email;

/** PNG → WebP with the browser's own encoder (no image library to install). */
async function toWebp(page: Page, png: Buffer): Promise<Buffer> {
  const base64 = await page.evaluate(
    async ({ data, quality }) => {
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
      const blob = await canvas.convertToBlob({ type: 'image/webp', quality });
      const buf = new Uint8Array(await blob.arrayBuffer());
      let s = '';
      for (const b of buf) s += String.fromCharCode(b);
      return btoa(s);
    },
    { data: png.toString('base64'), quality: QUALITY },
  );
  return Buffer.from(base64, 'base64');
}

async function save(page: Page, name: string) {
  // Let live updates and fonts settle.
  await page.waitForLoadState('networkidle');
  const webp = await toWebp(page, await page.screenshot());
  writeFileSync(new URL(`${name}.webp`, OUT), webp);
  const { width, height } = page.viewportSize()!;
  console.log(`${name}.webp  ${width}×${height} css px  ${(webp.length / 1024).toFixed(1)} KB`);
}

async function patient(browser: Browser, tokenId: string) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 780 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    locale: 'en-IN',
  });
  const page = await context.newPage();
  await page.goto(`${WEB}/t/${tokenId}`);
  await page.getByText('Your token', { exact: true }).waitFor();
  await save(page, 'patient');
  await context.close();
}

async function panel(browser: Browser) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    locale: 'en-IN',
  });
  const page = await context.newPage();
  await page.goto(`${WEB}/login`);
  await page.getByLabel('Email').fill(receptionEmail);
  await page.getByLabel('Password').fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Log in' }).click();
  await page.waitForURL(/\/panel$/);
  await page.getByRole('button', { name: /Call next/ }).waitFor();

  // The patient page shows a WAITING token a few places back in Dr. Rao's queue.
  const doctors = (await (await page.request.get(`${WEB}/api/doctors`)).json()) as {
    doctors: { id: string; name: string }[];
  };
  const rao = doctors.doctors.find((d) => d.name === 'Dr. Rao')!;
  const snap = (await (await page.request.get(`${WEB}/api/doctors/${rao.id}/today`)).json()) as {
    tokens: { id: string; status: string }[];
  };
  const waiting = snap.tokens.filter((t) => t.status === 'WAITING');
  const tokenId = (waiting[3] ?? waiting.at(-1))?.id;
  if (!tokenId) throw new Error('No WAITING token: run `npm -w backend run db:seed:demo` first');

  await save(page, 'panel');
  await context.close();
  return tokenId;
}

async function display(browser: Browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await context.newPage();
  await page.goto(`${WEB}/display/${DEMO_CLINIC_SLUG}?lang=en`);
  await page.getByText('Dr. Rao').first().waitFor();
  await save(page, 'display');
  await context.close();
}

mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome' });
try {
  const tokenId = await panel(browser);
  await patient(browser, tokenId);
  await display(browser);
} finally {
  await browser.close();
}
