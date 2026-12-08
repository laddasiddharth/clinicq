'use client';

import { useEffect } from 'react';
import './globals.css';

/** Last-resort error page (the root layout itself failed). Reports to Sentry (D-45). */
export default function GlobalError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    // Loaded on demand (D-45): no Sentry code in the bundle of pages that never fail.
    if (process.env.NEXT_PUBLIC_SENTRY_DSN) {
      void import('@sentry/nextjs').then((Sentry) => Sentry.captureException(error));
    }
  }, [error]);

  return (
    <html lang="en" className="h-full antialiased">
      <body className="flex min-h-full flex-col items-center justify-center gap-6 p-6 text-center text-lg">
        <title>Something went wrong · ClinicQ</title>
        <h1 className="text-2xl font-semibold">Something went wrong</h1>
        <p>Please try again. If it keeps happening, ask at the reception desk.</p>
        <button
          type="button"
          onClick={() => retry()}
          className="min-h-12 rounded-lg bg-teal-700 px-6 font-semibold text-white"
        >
          Try again
        </button>
      </body>
    </html>
  );
}
