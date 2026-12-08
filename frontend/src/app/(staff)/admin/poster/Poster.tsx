'use client';

import type { AuthResponse, StaffProfile } from '@clinicq/shared';
import { useRouter } from 'next/navigation';
import QRCode from 'qrcode';
import { type CSSProperties, useEffect, useState, useSyncExternalStore } from 'react';
import { Alert, Button } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { clinicLink } from '@/lib/webUrl';

type Ready = { staff: StaffProfile; link: string; svg: string };

/** A4 width in CSS pixels (96 dpi). */
export const A4_WIDTH_PX = (210 / 25.4) * 96;

/**
 * Printable A4 poster (Phase 2.7, D-29): clinic name, a QR to `${WEB_URL}/c/${slug}`, three
 * steps and the privacy line. Any staff role can print it; the QR only holds the public link.
 * The screen shows a preview sheet and a Print button; printing hides everything else.
 */
export function Poster() {
  const router = useRouter();
  const zoom = useSheetZoom();
  const [ready, setReady] = useState<Ready | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { staff } = await api<AuthResponse>('/auth/me');
        const link = clinicLink(staff.clinicSlug);
        // SVG stays sharp at any print size. "M" survives a crease or a smudge.
        const svg = await QRCode.toString(link, {
          type: 'svg',
          errorCorrectionLevel: 'M',
          margin: 0,
        });
        if (!cancelled) setReady({ staff, link, svg });
      } catch (err) {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) router.replace('/login');
        else setError(err instanceof ApiError ? err.message : 'Could not make the poster.');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [router]);

  if (error) {
    return (
      <main className="p-6">
        <Alert>{error}</Alert>
      </main>
    );
  }
  if (!ready) return <main className="p-6 text-slate-500">Loading…</main>;

  const { staff, link, svg } = ready;

  return (
    <main className="flex flex-1 flex-col items-center gap-4 bg-slate-100 p-4 print:block print:bg-white print:p-0">
      {/* A4, no browser margins: the sheet below sets its own. */}
      <style>{'@page { size: A4; margin: 0; }'}</style>

      <div className="flex w-full max-w-[210mm] flex-wrap items-center justify-between gap-3 print:hidden">
        <div>
          <h1 className="text-2xl font-bold">QR poster</h1>
          <p className="text-slate-600">
            Print on A4 and put it up at the entrance and the reception desk.
          </p>
        </div>
        <Button onClick={() => window.print()}>Print poster</Button>
      </div>

      <article
        aria-label="Poster preview"
        style={{ '--sheet-zoom': zoom } as CSSProperties}
        // Shrunk on screens narrower than A4; printed at full size, a hair under 297 mm so
        // rounding never spills onto a blank second page.
        className="flex h-[297mm] w-[210mm] shrink-0 flex-col items-center bg-white px-[18mm] py-[16mm] text-center text-slate-900 shadow-xl [zoom:var(--sheet-zoom)] print:h-[296mm] print:shadow-none print:[zoom:1]"
      >
        <p className="text-[16pt] font-semibold uppercase tracking-[0.2em] text-teal-700">
          Take your token
        </p>
        <h2 className="mt-[3mm] text-[34pt] font-black leading-tight">{staff.clinicName}</h2>

        <div
          role="img"
          aria-label={`QR code for ${link}`}
          className="mt-[10mm] w-[115mm] [&>svg]:h-auto [&>svg]:w-full"
          // reason: SVG markup generated locally by the qrcode package from our own URL.
          dangerouslySetInnerHTML={{ __html: svg }}
        />
        <p className="mt-[4mm] font-mono text-[12pt] text-slate-600 break-all">{link}</p>

        <ol className="mt-[10mm] flex w-full flex-col gap-[4mm] text-left text-[17pt]">
          {[
            'Scan the code with your phone camera.',
            'Choose your doctor and enter your name and mobile number.',
            'Watch your place in the queue live. Your phone will tell you when it is your turn.',
          ].map((step, i) => (
            <li key={i} className="flex items-start gap-[5mm]">
              <span className="flex size-[11mm] shrink-0 items-center justify-center rounded-full bg-teal-700 text-[16pt] font-bold text-white">
                {i + 1}
              </span>
              <span className="pt-[1.5mm]">{step}</span>
            </li>
          ))}
        </ol>

        <p className="mt-auto text-[14pt] text-slate-700">
          No smartphone? Ask at reception for a token.
        </p>
        <p className="mt-[3mm] text-[12pt] text-slate-500">
          We only use your name and phone to manage the queue.
        </p>
      </article>
    </main>
  );
}

/** Preview scale that fits the A4 sheet on narrow screens (tablets, phones). 1 on the server. */
export function useSheetZoom(): number {
  return useSyncExternalStore(
    (onChange) => {
      window.addEventListener('resize', onChange);
      return () => window.removeEventListener('resize', onChange);
    },
    () => Math.min(1, Math.round(((window.innerWidth - 32) / A4_WIDTH_PX) * 100) / 100),
    () => 1,
  );
}
