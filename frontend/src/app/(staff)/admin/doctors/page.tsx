import type { Metadata } from 'next';
import { DoctorsAdmin } from './DoctorsAdmin';

export const metadata: Metadata = { title: 'Doctors' };

/** Staff data is loaded in the browser through /api (first-party cookie, D-13). */
export default function DoctorsPage() {
  return <DoctorsAdmin />;
}
