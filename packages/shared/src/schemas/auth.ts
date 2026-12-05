import { z } from 'zod';
import type { StaffRole } from './enums';

export const LoginInput = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email('Enter a valid email')),
  password: z.string().min(1, 'Password is required').max(200),
});
export type LoginInput = z.infer<typeof LoginInput>;

/** The logged-in staff member, as returned by POST /auth/login and GET /auth/me. */
export interface StaffProfile {
  id: string;
  name: string;
  email: string;
  role: StaffRole;
  clinicId: string;
  clinicName: string;
  /** Public link is `${WEB_URL}/c/${clinicSlug}` (QR poster, D-29). */
  clinicSlug: string;
  doctorId: string | null;
}

export interface AuthResponse {
  staff: StaffProfile;
}

/** GET /auth/socket-ticket: proves who a staff socket is, across domains (D-21). */
export interface SocketTicketResponse {
  ticket: string;
  expiresInSec: number;
}
