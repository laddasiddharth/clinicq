import type { Metadata } from 'next';
import { StaffAdmin } from './StaffAdmin';

export const metadata: Metadata = { title: 'Staff' };

/** Staff data is loaded in the browser through /api (first-party cookie, D-13). */
export default function Page() {
  return <StaffAdmin />;
}
