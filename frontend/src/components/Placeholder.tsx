import Link from 'next/link';
import type { ReactNode } from 'react';

/** Temporary screen used by Phase 0 routes; replaced as each phase builds the real page. */
export function Placeholder({
  title,
  phase,
  children,
}: {
  title: string;
  phase: number;
  children?: ReactNode;
}) {
  return (
    <main className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-4 p-6">
      <p className="text-sm font-medium uppercase tracking-wide text-teal-700">ClinicQ</p>
      <h1 className="text-3xl font-bold">{title}</h1>
      {children}
      <p className="text-base text-slate-500">Built in Phase {phase}.</p>
      <Link href="/" className="text-teal-700 underline">
        Home
      </Link>
    </main>
  );
}
