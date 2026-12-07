import type { Metadata } from 'next';
import { ClinicSettings } from './ClinicSettings';

export const metadata: Metadata = { title: 'Clinic details' };

/** Staff data is loaded in the browser through /api (first-party cookie, D-13). */
export default function Page() {
  return <ClinicSettings />;
}
