import type { Metadata } from 'next';
import { DoctorView } from './DoctorView';

export const metadata: Metadata = { title: 'Doctor view' };

/** Staff data is loaded in the browser through /api (first-party cookie, D-13). */
export default function DoctorPage() {
  return <DoctorView />;
}
