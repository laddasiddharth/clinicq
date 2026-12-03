import type { StaffClaims } from '../lib/jwt';

declare global {
  namespace Express {
    interface Request {
      /** Set by `requireAuth`. */
      staff?: {
        id: string;
        clinicId: string;
        role: StaffClaims['role'];
        doctorId: string | null;
      };
    }
  }
}

export {};
