import type { StaffRole } from '@clinicq/shared';
import Link from 'next/link';

type Page = 'panel' | 'doctor';

/** Where each role can go from the queue screens (D-51). */
export function staffLinks(role: StaffRole, page: Page): { href: string; label: string }[] {
  const links: { href: string; label: string }[] = [];
  if (role === 'DOCTOR') {
    links.push(
      page === 'panel'
        ? { href: '/doctor', label: 'My queue' }
        : { href: '/panel', label: 'Full list' },
    );
    return links;
  }
  links.push(
    page === 'panel'
      ? { href: '/doctor', label: 'Doctor view' }
      : { href: '/panel', label: 'Reception panel' },
  );
  if (role === 'OWNER') {
    links.push({ href: '/admin', label: 'Admin' }, { href: '/reports', label: 'Reports' });
  } else {
    // Reception may mark a doctor "Absent today" there (D-36).
    links.push({ href: '/admin/doctors', label: 'Doctors' });
  }
  return links;
}

/** Header links of the panel and the doctor view. */
export function StaffLinks({ role, page }: { role: StaffRole; page: Page }) {
  return (
    <nav aria-label="Staff" className="flex flex-wrap items-center gap-1">
      {staffLinks(role, page).map((l) => (
        <Link
          key={l.href}
          href={l.href}
          className="flex min-h-12 items-center rounded-lg px-3 font-semibold text-teal-800 hover:bg-teal-50"
        >
          {l.label}
        </Link>
      ))}
    </nav>
  );
}
