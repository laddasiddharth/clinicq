import type { Metadata } from 'next';
import { Onboarding } from './Onboarding';

export const metadata: Metadata = { title: 'Clinic admin' };

/** Staff data is loaded in the browser through /api (first-party cookie, D-13). */
export default function AdminPage() {
  return <Onboarding />;
}
