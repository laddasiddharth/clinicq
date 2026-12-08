'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

const links = [
  { href: '/admin', label: 'Setup' },
  { href: '/admin/doctors', label: 'Doctors' },
  { href: '/admin/staff', label: 'Staff' },
  { href: '/admin/clinic', label: 'Clinic' },
  { href: '/admin/poster', label: 'QR poster' },
  { href: '/admin/desk-card', label: 'Desk card' },
  { href: '/reports', label: 'Reports' },
  { href: '/panel', label: 'Reception panel' },
];

/** Admin section nav. `usePathname` sits under the layout's Suspense (cacheComponents). */
export function AdminNav() {
  const pathname = usePathname();
  const isCurrent = (href: string) =>
    href === '/admin' ? pathname === '/admin' : pathname.startsWith(href);
  return (
    <nav
      aria-label="Admin"
      className="overflow-x-auto border-b border-slate-200 bg-white print:hidden"
    >
      <ul className="mx-auto flex max-w-3xl gap-1 px-4 py-2">
        {links.map((l) => (
          <li key={l.href}>
            <Link
              href={l.href}
              aria-current={isCurrent(l.href) ? 'page' : undefined}
              className="flex min-h-12 items-center whitespace-nowrap rounded-lg px-3 text-base font-semibold text-slate-700 hover:bg-slate-100 aria-[current=page]:bg-teal-50 aria-[current=page]:text-teal-800"
            >
              {l.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
