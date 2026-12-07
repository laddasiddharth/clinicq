'use client';

import type { AuthResponse, StaffProfile } from '@clinicq/shared';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api, ApiError } from '@/lib/api';

/** The logged-in staff member for admin pages; sends to /login on 401. */
export function useMe() {
  const router = useRouter();
  const [me, setMe] = useState<StaffProfile | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api<AuthResponse>('/auth/me')
      .then(({ staff }) => {
        if (!cancelled) setMe(staff);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) router.replace('/login');
        else setError(err instanceof ApiError ? err.message : 'Could not load your account.');
      });
    return () => {
      cancelled = true;
    };
  }, [router]);

  return { me, error };
}
