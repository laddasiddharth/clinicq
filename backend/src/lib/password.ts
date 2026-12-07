import { createHash } from 'node:crypto';

/**
 * Short fingerprint of a staff member's password hash, carried in the session JWT (`pwv`).
 * `requireAuth` compares it with the current hash, so a password reset ends every older
 * session at once (D-36) without a sessions table. Leaks nothing usable: it is a hash of a hash.
 */
export function passwordVersion(passwordHash: string): string {
  return createHash('sha256').update(passwordHash).digest('base64url').slice(0, 16);
}
