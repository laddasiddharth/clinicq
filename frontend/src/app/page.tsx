import { DEMO_CLINIC_SLUG, DEMO_LOGINS, DEMO_PASSWORD } from '@clinicq/shared/demo';
import type { Metadata } from 'next';
import Link from 'next/link';
import QRCode from 'qrcode';

const title = 'ClinicQ: live clinic queue on the patient’s phone';
const description =
  'Patients scan a QR code, take a token and watch their place in the queue live on their phone. Reception runs the queue with one button; a TV shows who is next.';

export const metadata: Metadata = {
  title: { absolute: title },
  description,
  alternates: { canonical: '/' },
  // Link previews in WhatsApp, Slack, LinkedIn and the like.
  openGraph: { title, description, url: '/', siteName: 'ClinicQ', type: 'website' },
  twitter: { card: 'summary', title, description },
};

const primaryLink =
  'inline-flex min-h-12 items-center justify-center rounded-xl bg-teal-700 px-6 py-3 text-lg font-semibold text-white hover:bg-teal-800';
const secondaryLink =
  'inline-flex min-h-12 items-center justify-center rounded-xl border border-slate-300 bg-white px-6 py-3 text-lg font-semibold text-slate-900 hover:border-teal-700';

/** Screenshots from `npm -w e2e run screenshots` (demo clinic). Sizes are the WebP's pixels. */
const shots = [
  {
    src: '/landing/patient.webp',
    width: 780,
    height: 1560,
    alt: 'A patient’s phone showing token 14, waiting, with 4 people ahead and a 25–40 minute estimated wait.',
    title: 'The patient’s phone',
    text: 'Scan the QR on the wall, take a token, and see your place and wait update live. In English, Telugu or Hindi.',
    frame: 'mx-auto w-full max-w-60',
  },
  {
    src: '/landing/panel.webp',
    width: 1280,
    height: 800,
    alt: 'The reception panel: now serving token 10, a Call next button, and the list of waiting patients.',
    title: 'The reception desk',
    text: 'One button calls the next patient. Skip, recall, walk-ins and undo are a click away; two desks never call the same patient.',
    frame: 'w-full',
  },
  {
    src: '/landing/display.webp',
    width: 1280,
    height: 720,
    alt: 'The waiting-room TV: Dr. Rao now serving 10, next 11, 12 and 13.',
    title: 'The waiting-room TV',
    text: 'Shows who is being seen and who is next for every doctor, and announces each call.',
    frame: 'w-full',
  },
];

const roleLabel = { RECEPTIONIST: 'Reception', DOCTOR: 'Doctor', OWNER: 'Owner' } as const;

/**
 * The live demo's take-a-token link, from NEXT_PUBLIC_WEB_URL (fixed at build, D-29), so a
 * visitor on a laptop can open the patient side on their phone. The QR is drawn here at build
 * time: no client JS.
 */
const demoLink = `${new URL(process.env.NEXT_PUBLIC_WEB_URL || 'http://localhost:3000').origin}/c/${DEMO_CLINIC_SLUG}`;
const demoLinkText = demoLink.replace(/^https?:\/\//, '');

export default async function Home() {
  const demoQr = await QRCode.toString(demoLink, { type: 'svg', margin: 1 });
  return (
    <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-16 px-5 py-8 text-lg">
      <header className="flex items-center justify-between">
        <p className="text-sm font-semibold uppercase tracking-wide text-teal-700">ClinicQ</p>
        <Link href="/login" className="text-base font-medium text-teal-800 underline">
          Staff login
        </Link>
      </header>

      <section className="flex max-w-3xl flex-col gap-5">
        <h1 className="text-4xl font-bold leading-tight sm:text-5xl">
          No more crowded waiting rooms
        </h1>
        <p className="text-xl text-slate-700">
          Patients sit for hours in a packed room because nobody can tell them when their turn will
          come. Step out, and you might miss your name being called.
        </p>
        <p className="text-xl text-slate-700">
          With ClinicQ they take a token from their phone and watch their place in the queue live.
          They can wait outside, or come back when it is nearly their turn.
        </p>
        <div className="flex flex-wrap gap-3 pt-2">
          <Link href="/register" className={primaryLink}>
            Register your clinic
          </Link>
          <a href="#demo" className={secondaryLink}>
            Try the demo
          </a>
        </div>
        <p className="text-base text-slate-500">
          Works in any phone browser: nothing for patients to install.
        </p>
      </section>

      <section aria-labelledby="how" className="flex flex-col gap-8">
        <h2 id="how" className="text-3xl font-bold">
          How it works
        </h2>
        <div className="grid gap-10 md:grid-cols-[1fr_2fr]">
          {shots.map((s, i) => (
            <figure key={s.src} className={`flex flex-col gap-3 ${i === 0 ? 'md:row-span-2' : ''}`}>
              <div className={s.frame}>
                {/* Landing page only: real screenshots, lazy so they cost nothing up front (D-49). */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={s.src}
                  width={s.width}
                  height={s.height}
                  alt={s.alt}
                  loading="lazy"
                  decoding="async"
                  className="h-auto w-full rounded-2xl border border-slate-200 shadow-sm"
                />
              </div>
              <figcaption>
                <span className="font-semibold">{s.title}.</span>{' '}
                <span className="text-slate-700">{s.text}</span>
              </figcaption>
            </figure>
          ))}
        </div>
      </section>

      <section
        id="demo"
        aria-labelledby="demo-title"
        className="flex scroll-mt-6 flex-col gap-5 rounded-2xl bg-slate-50 p-6"
      >
        <h2 id="demo-title" className="text-3xl font-bold">
          Try the demo
        </h2>
        <p className="text-slate-700">
          The demo clinic has two doctors and a queue already running. Open it as a patient on your
          phone and as reception on a laptop, call the next patient, and watch the phone update.
        </p>
        <div className="flex flex-wrap gap-3">
          <Link href={`/c/${DEMO_CLINIC_SLUG}`} className={primaryLink}>
            Take a token as a patient
          </Link>
          <Link href={`/display/${DEMO_CLINIC_SLUG}`} className={secondaryLink}>
            Open the waiting-room TV
          </Link>
          <Link href="/login" className={secondaryLink}>
            Log in as staff
          </Link>
        </div>
        <div className="flex items-center gap-5 rounded-xl border border-slate-200 bg-white p-4">
          <div
            role="img"
            aria-label={`QR code for ${demoLinkText}`}
            className="hidden w-32 shrink-0 sm:block [&>svg]:h-auto [&>svg]:w-full"
            // reason: SVG markup generated locally by the qrcode package from our own URL.
            dangerouslySetInnerHTML={{ __html: demoQr }}
          />
          <div className="flex min-w-0 flex-col gap-1">
            <p className="font-semibold">
              <span className="hidden sm:inline">Scan with your phone, or share the link</span>
              <span className="sm:hidden">Share the patient link</span>
            </p>
            <a href={demoLink} className="break-all font-mono text-base text-teal-800 underline">
              {demoLinkText}
            </a>
            <p className="text-base text-slate-600">
              Opens the demo clinic’s take-a-token page, the same page patients reach from the QR
              poster.
            </p>
          </div>
        </div>
        <div className="flex flex-col gap-2">
          <h3 className="font-semibold">Staff logins (password for all three: {DEMO_PASSWORD})</h3>
          <dl className="grid max-w-xl grid-cols-[auto_1fr] gap-x-6 gap-y-1">
            {DEMO_LOGINS.map((l) => (
              <div key={l.email} className="contents">
                <dt className="text-slate-600">{roleLabel[l.role]}</dt>
                <dd className="font-mono text-base leading-7">{l.email}</dd>
              </div>
            ))}
          </dl>
        </div>
        <p className="text-base text-slate-600">
          Everything works except changing staff accounts and clinic details. The demo resets every
          night, so feel free to call, skip and close the queue.
        </p>
      </section>

      <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-6 text-base text-slate-500">
        <p>ClinicQ: real-time clinic queue and tokens.</p>
        <Link href="/register" className="font-medium text-teal-800 underline">
          Register your clinic
        </Link>
      </footer>
    </main>
  );
}
