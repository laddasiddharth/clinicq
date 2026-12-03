import type { StaffRole } from '@clinicq/shared';
import { jwtVerify, SignJWT } from 'jose';
import { env } from '../config/env';

/** What a staff session cookie carries. Re-checked against the DB on sensitive reads (/auth/me). */
export interface StaffClaims {
  sub: string; // staff id
  clinicId: string;
  role: StaffRole;
  doctorId: string | null;
}

export const SESSION_TTL_SECONDS = 12 * 60 * 60; // one clinic shift
const secret = new TextEncoder().encode(env.JWT_SECRET);
const ISSUER = 'clinicq';

export async function signStaffToken(claims: StaffClaims): Promise<string> {
  return new SignJWT({ clinicId: claims.clinicId, role: claims.role, doctorId: claims.doctorId })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(claims.sub)
    .setIssuer(ISSUER)
    .setIssuedAt()
    .setExpirationTime(`${SESSION_TTL_SECONDS}s`)
    .sign(secret);
}

/** Returns the claims, or null if the token is missing, expired, tampered with or malformed. */
export async function verifyStaffToken(token: string | undefined): Promise<StaffClaims | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, secret, { issuer: ISSUER, algorithms: ['HS256'] });
    const { sub, clinicId, role, doctorId } = payload;
    if (typeof sub !== 'string' || typeof clinicId !== 'string') return null;
    if (role !== 'OWNER' && role !== 'RECEPTIONIST' && role !== 'DOCTOR') return null;
    return { sub, clinicId, role, doctorId: typeof doctorId === 'string' ? doctorId : null };
  } catch {
    return null;
  }
}
