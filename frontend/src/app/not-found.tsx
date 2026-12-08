import Link from 'next/link';

/** 404 for unknown pages, clinic links and token links. */
export default function NotFound() {
  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center gap-4 p-6 text-lg">
      <p className="text-sm font-semibold uppercase tracking-wide text-teal-700">ClinicQ</p>
      <h1 className="text-3xl font-bold">Page not found</h1>
      <p className="text-slate-700">
        This link doesn&apos;t lead anywhere. If you scanned a clinic&apos;s QR code or opened your
        token link, check that it is complete, or ask at the reception desk.
      </p>
      <Link
        href="/"
        className="inline-flex min-h-12 items-center justify-center self-start rounded-xl bg-teal-700 px-6 py-3 font-semibold text-white hover:bg-teal-800"
      >
        Go to the home page
      </Link>
    </main>
  );
}
