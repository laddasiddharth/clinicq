import type { Metadata } from 'next';
import Link from 'next/link';
import { LoginForm } from './LoginForm';

export const metadata: Metadata = { title: 'Staff login' };

export default function LoginPage() {
  return (
    <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center gap-6 p-6">
      <div>
        <p className="text-sm font-semibold uppercase tracking-wide text-teal-700">ClinicQ</p>
        <h1 className="text-3xl font-bold">Staff login</h1>
      </div>
      <LoginForm />
      <p className="text-lg text-slate-600">
        New clinic?{' '}
        <Link href="/register" className="font-semibold text-teal-700 underline">
          Register
        </Link>
      </p>
    </main>
  );
}
