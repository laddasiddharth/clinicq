import type { Metadata } from 'next';
import Link from 'next/link';
import { RegisterForm } from './RegisterForm';

export const metadata: Metadata = { title: 'Register your clinic' };

export default function RegisterPage() {
  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col gap-6 p-6">
      <div>
        <p className="text-sm font-semibold uppercase tracking-wide text-teal-700">ClinicQ</p>
        <h1 className="text-3xl font-bold">Register your clinic</h1>
        <p className="mt-2 text-lg text-slate-600">
          Free to start. You&apos;ll add doctors and print the QR poster next.
        </p>
      </div>
      <RegisterForm />
      <p className="text-lg text-slate-600">
        Already registered?{' '}
        <Link href="/login" className="font-semibold text-teal-700 underline">
          Log in
        </Link>
      </p>
    </main>
  );
}
