import type { Metadata } from 'next';
import { Poster } from './Poster';

export const metadata: Metadata = { title: 'QR poster' };

/** Staff data is loaded in the browser through /api (first-party cookie, D-13). */
export default function PosterPage() {
  return <Poster />;
}
