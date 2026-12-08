/**
 * The public demo clinic (5.5, D-49). Zod-free so the landing page can import it.
 * The password is published on the landing page on purpose: the demo clinic is rebuilt every
 * night, and its staff accounts and clinic details can't be changed (403 DEMO_LOCKED).
 */
export const DEMO_CLINIC_SLUG = 'demo-clinic';
export const DEMO_PASSWORD = 'demo1234';

export const DEMO_LOGINS = [
  { role: 'RECEPTIONIST', email: 'reception@demo.test' },
  { role: 'DOCTOR', email: 'dr.rao@demo.test' },
  { role: 'OWNER', email: 'owner@demo.test' },
] as const satisfies readonly { role: 'OWNER' | 'RECEPTIONIST' | 'DOCTOR'; email: string }[];
