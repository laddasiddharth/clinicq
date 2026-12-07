import { Suspense } from 'react';
import { AdminNav } from './AdminNav';

/** Admin pages share a nav; it is hidden when printing (the poster prints on its own). */
export default function AdminLayout({ children }: LayoutProps<'/admin'>) {
  return (
    <div className="flex flex-1 flex-col">
      <Suspense fallback={<div className="h-16 border-b border-slate-200 print:hidden" />}>
        <AdminNav />
      </Suspense>
      {children}
    </div>
  );
}
