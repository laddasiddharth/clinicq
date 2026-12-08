import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from 'react';

/** Small set of primitives. Tailwind only, no UI library (CLAUDE.md). Buttons ≥ 48px tall. */

const buttonStyles = {
  primary: 'bg-teal-700 text-white hover:bg-teal-800 disabled:bg-teal-700/50',
  secondary:
    'border border-slate-300 bg-white text-slate-900 hover:border-teal-700 disabled:text-slate-400',
  danger: 'bg-rose-700 text-white hover:bg-rose-800 disabled:bg-rose-700/50',
  warning: 'bg-amber-500 text-slate-950 hover:bg-amber-600 disabled:bg-amber-500/50',
} as const;

export function Button({
  variant = 'primary',
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: keyof typeof buttonStyles }) {
  return (
    <button
      type="button"
      {...props}
      className={`min-h-12 rounded-xl px-5 py-3 text-lg font-semibold transition-colors disabled:cursor-not-allowed ${buttonStyles[variant]} ${className}`}
    />
  );
}

export function TextField({
  label,
  error,
  id,
  ...props
}: InputHTMLAttributes<HTMLInputElement> & { label: string; error?: string; id: string }) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="font-medium">
        {label}
      </label>
      <input
        id={id}
        {...props}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        className="min-h-12 rounded-xl border border-slate-300 px-4 text-lg outline-none focus:border-teal-700 focus:ring-2 focus:ring-teal-700/20 aria-invalid:border-rose-600"
      />
      {error && (
        <p id={`${id}-error`} className="text-base text-rose-700">
          {error}
        </p>
      )}
    </div>
  );
}

export function Alert({
  tone = 'error',
  children,
}: {
  tone?: 'error' | 'info';
  children: ReactNode;
}) {
  const styles =
    tone === 'error'
      ? 'border-rose-200 bg-rose-50 text-rose-900'
      : 'border-sky-200 bg-sky-50 text-sky-900';
  return (
    <div role={tone === 'error' ? 'alert' : 'status'} className={`rounded-xl border p-4 ${styles}`}>
      {children}
    </div>
  );
}

/** Narrow, centred column for patient screens. */
export function PatientShell({ children }: { children: ReactNode }) {
  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col gap-5 p-5">
      <p className="text-sm font-semibold uppercase tracking-wide text-teal-700">ClinicQ</p>
      {children}
    </main>
  );
}

/**
 * Suspense fallback with no words: the static shell can't know the patient's language (D-47).
 */
export function LoadingBlock() {
  return (
    <div aria-busy="true" className="flex animate-pulse flex-col gap-3" aria-hidden="true">
      <div className="h-8 w-2/3 rounded-lg bg-slate-200" />
      <div className="h-24 rounded-xl bg-slate-100" />
      <div className="h-24 rounded-xl bg-slate-100" />
    </div>
  );
}
