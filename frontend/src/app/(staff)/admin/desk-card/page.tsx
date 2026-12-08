import type { Metadata } from 'next';
import { DeskCard } from './DeskCard';

export const metadata: Metadata = { title: 'Desk card' };

/** Printable cheat sheet for the reception desk (5.7 pilot). Any staff role. */
export default function DeskCardPage() {
  return <DeskCard />;
}
