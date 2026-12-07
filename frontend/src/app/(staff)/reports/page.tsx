import type { Metadata } from 'next';
import { Reports } from './Reports';

export const metadata: Metadata = { title: 'Reports' };

/** Staff data is loaded in the browser through /api (first-party cookie, D-13). */
export default function ReportsPage() {
  return <Reports />;
}
