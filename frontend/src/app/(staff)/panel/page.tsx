import type { Metadata } from 'next';
import { Panel } from './Panel';

export const metadata: Metadata = { title: 'Reception panel' };

/** Staff data is loaded in the browser through /api (first-party cookie, D-13). */
export default function PanelPage() {
  return <Panel />;
}
