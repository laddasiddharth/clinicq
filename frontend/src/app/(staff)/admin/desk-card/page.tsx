import type { Metadata } from 'next';
import { DeskCard } from './DeskCard';

export const metadata: Metadata = { title: 'Desk card' };

/** Printable cheat sheet for the reception desk (for the pilot). Any staff role. */
export default function DeskCardPage() {
  return <DeskCard />;
}
