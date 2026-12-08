'use client';

import type { AuthResponse, StaffProfile } from '@clinicq/shared';
import { useRouter } from 'next/navigation';
import { type CSSProperties, type ReactNode, useEffect, useState } from 'react';
import { Alert, Button } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { publicWebOrigin } from '@/lib/webUrl';
import { useSheetZoom } from '../poster/Poster';

type Ready = { staff: StaffProfile; origin: string };

/**
 * One A4 page for the reception desk (for the pilot): the buttons and keys, what the connection
 * banners mean (D-22, D-50), and the everyday "what do I do when…". The texts follow the panel
 * exactly; change them together. A blank line at the bottom is for the helper's phone number.
 */
export function DeskCard() {
  const router = useRouter();
  const zoom = useSheetZoom();
  const [ready, setReady] = useState<Ready | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api<AuthResponse>('/auth/me')
      .then(({ staff }) => {
        if (!cancelled) setReady({ staff, origin: publicWebOrigin() });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) router.replace('/login');
        else setError(err instanceof ApiError ? err.message : 'Could not make the desk card.');
      });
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

  const { staff, origin } = ready;
  const host = origin.replace(/^https?:\/\//, '');

  return (
    <main className="flex flex-1 flex-col items-center gap-4 bg-slate-100 p-4 print:block print:bg-white print:p-0">
      <style>{'@page { size: A4; margin: 0; }'}</style>

      <div className="flex w-full max-w-[210mm] flex-wrap items-center justify-between gap-3 print:hidden">
        <div>
          <h1 className="text-2xl font-bold">Desk card</h1>
          <p className="text-slate-600">Print it and keep it next to the reception computer.</p>
        </div>
        <Button onClick={() => window.print()}>Print desk card</Button>
      </div>

      <article
        aria-label="Desk card preview"
        style={{ '--sheet-zoom': zoom } as CSSProperties}
        className="flex h-[297mm] w-[210mm] shrink-0 flex-col bg-white px-[14mm] py-[12mm] text-[12pt] leading-snug text-slate-900 shadow-xl [zoom:var(--sheet-zoom)] print:h-[296mm] print:shadow-none print:[zoom:1]"
      >
        <header className="flex items-end justify-between border-b-2 border-teal-700 pb-[3mm]">
          <div>
            <p className="text-[10pt] font-semibold uppercase tracking-[0.15em] text-teal-700">
              ClinicQ · reception desk
            </p>
            <h2 className="text-[20pt] font-black leading-tight">{staff.clinicName}</h2>
          </div>
          <div className="text-right font-mono text-[9.5pt] text-slate-700">
            <p>Panel: {host}/panel</p>
            <p>
              TV: {host}/display/{staff.clinicSlug}
            </p>
          </div>
        </header>

        <div className="mt-[5mm] grid flex-1 grid-cols-2 gap-x-[8mm] gap-y-[5mm] content-start">
          <Box title="Every patient">
            <Row k="N" label="Call next">
              The patient being seen is marked done and the next one is called. Their phone and the
              TV update at once.
            </Row>
            <Row k="D" label="Done">
              Finished, nobody called yet. Use it before a break.
            </Row>
            <Row k="S" label="Skip (no-show)">
              Called but not here. They move to <b>Skipped</b>; <b>Recall</b> brings them back as
              the very next patient.
            </Row>
            <Row k="U" label="Undo">
              Reverses your last action. Only for 30 seconds, and only if nobody changed the queue
              since.
            </Row>
            <p className="mt-[2mm] text-slate-600">
              Keys work when the cursor is not in a text box.
            </p>
          </Box>

          <Box title="When the connection drops">
            <Banner tone="bg-amber-100 text-amber-950" label="Reconnecting…">
              Keep working; the list catches up.
            </Banner>
            <Banner tone="bg-rose-100 text-rose-950" label="Offline">
              Only Call next, Done and Skip work. They are saved and sent when the connection is
              back. Everything else waits.
            </Banner>
            <Banner tone="bg-amber-50 text-amber-950 border border-amber-300" label="Not sent yet">
              Your taps since the drop, in order. The list already shows them.
            </Banner>
            <Banner tone="bg-rose-100 text-rose-950" label="…was not sent">
              The queue changed meanwhile (another desk, a cancellation), so they were not sent.{' '}
              <b>Read the list again before calling anyone.</b>
            </Banner>
          </Box>

          <Box title="Walk-ins and phone calls">
            <p>
              <b>Add walk-in</b> on the panel: name, mobile if they have one. They get the next
              number, like everyone else.
            </p>
            <p>
              <b>Priority</b> (emergency) goes next, before everyone waiting. The TV shows
              &ldquo;E&rdquo; instead of a number.
            </p>
            <p>No smartphone? Add them as a walk-in and tell them their number.</p>
          </Box>

          <Box title="The day">
            <p>
              <b>Pause</b> for the doctor&rsquo;s break: phones show the break and nobody can be
              called. <b>Resume</b> after.
            </p>
            <p>
              <b>Close day</b> at the end: everyone still waiting is cancelled and told. Not
              undoable after 30 seconds.
            </p>
            <p>
              <b>Doctor not coming:</b> Admin → Doctors → <b>Absent today</b>. Waiting patients are
              told the doctor is unavailable.
            </p>
          </Box>

          <Box title="If a patient asks">
            <p>
              <b>&ldquo;Where am I?&rdquo;</b> Find their number in the Waiting list: the position
              and wait are on their phone page.
            </p>
            <p>
              <b>&ldquo;I lost the page.&rdquo;</b> Tell them their number; they keep their place.
            </p>
            <p>
              <b>&ldquo;Can I go out?&rdquo;</b> Yes: with Telegram alerts on, they get a message
              when 2 people are ahead.
            </p>
          </Box>

          <Box title="Messages on screen">
            <p>
              <b>&ldquo;Queue was updated on another device&rdquo;</b>: someone else changed it
              first. Look at the list, then tap again if still needed.
            </p>
            <p>
              <b>&ldquo;The queue is paused&rdquo;</b>: Resume before calling.
            </p>
            <p>
              <b>Logged out?</b> Log in again; nothing is lost.
            </p>
          </Box>
        </div>

        <footer className="mt-[5mm] flex items-end justify-between border-t border-slate-300 pt-[4mm] text-[11pt]">
          <p>
            Stuck? Call: <span className="inline-block w-[70mm] border-b border-slate-500" />
          </p>
          <p className="text-[9pt] text-slate-500">Paper tokens still work if all else fails.</p>
        </footer>
      </article>
    </main>
  );
}

function Box({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-[2mm]">
      <h3 className="text-[13.5pt] font-bold text-teal-800">{title}</h3>
      {children}
    </section>
  );
}

function Row({ k, label, children }: { k: string; label: string; children: ReactNode }) {
  return (
    <div className="flex gap-[3mm]">
      <kbd className="flex size-[8mm] shrink-0 items-center justify-center rounded border border-slate-400 font-mono text-[11pt] font-bold">
        {k}
      </kbd>
      <p>
        <b>{label}</b>: {children}
      </p>
    </div>
  );
}

function Banner({ tone, label, children }: { tone: string; label: string; children: ReactNode }) {
  return (
    <p>
      <span className={`mr-[2mm] rounded px-[2mm] py-[0.5mm] font-semibold ${tone}`}>{label}</span>
      {children}
    </p>
  );
}
