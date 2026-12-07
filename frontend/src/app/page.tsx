import Link from 'next/link';

const routes = [
  { href: '/c/demo-clinic', label: 'Take a token (patient)' },
  { href: '/t/example', label: 'My token (patient)' },
  { href: '/display/demo-clinic', label: 'Waiting-room display' },
  { href: '/register', label: 'Register a clinic' },
  { href: '/login', label: 'Staff login' },
  { href: '/panel', label: 'Receptionist panel' },
  { href: '/doctor', label: 'Doctor view' },
  { href: '/admin', label: 'Clinic admin' },
  { href: '/reports', label: 'Reports' },
];

export default function Home() {
  return (
    <main className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-6 p-6">
      <div>
        <p className="text-sm font-medium uppercase tracking-wide text-teal-700">ClinicQ</p>
        <h1 className="text-3xl font-bold">No more crowded waiting rooms</h1>
        <p className="mt-2 text-slate-600">
          Scan, take a token, and watch your place in the queue live on your phone.
        </p>
      </div>
      <nav className="flex flex-col gap-2">
        {routes.map((r) => (
          <Link
            key={r.href}
            href={r.href}
            className="rounded-lg border border-slate-200 px-4 py-3 hover:border-teal-600"
          >
            {r.label}
          </Link>
        ))}
      </nav>
    </main>
  );
}
