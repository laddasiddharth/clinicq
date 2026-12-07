import type { StaffRole } from '@clinicq/shared';
import { jwtVerify, SignJWT } from 'jose';
import { env } from '../config/env';

/** What a staff session cookie carries. Re-checked against the DB on sensitive reads (/auth/me). */
export interface StaffClaims {
  sub: string; // staff id
  clinicId: string;
  role: StaffRole;
  doctorId: string | null;
  /** Password fingerprint (sessions only, D-36); see lib/password.ts. */
  pwv?: string;
}

export const SESSION_TTL_SECONDS = 12 * 60 * 60; // one clinic shift
/** A socket ticket only has to survive one handshake (D-21). */
export const SOCKET_TICKET_TTL_SECONDS = 60;
const secret = new TextEncoder().encode(env.JWT_SECRET);
const ISSUER = 'clinicq';
/** Different issuer, so a ticket is never accepted as a session and vice versa. */
const SOCKET_ISSUER = 'clinicq-socket';

function sign(claims: StaffClaims, issuer: string, ttlSeconds: number): Promise<string> {
  return new SignJWT({
    clinicId: claims.clinicId,
    role: claims.role,
    doctorId: claims.doctorId,
    ...(claims.pwv ? { pwv: claims.pwv } : {}),
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(claims.sub)
    .setIssuer(issuer)
    .setIssuedAt()
    .setExpirationTime(`${ttlSeconds}s`)
    .sign(secret);
}

export function signStaffToken(claims: StaffClaims): Promise<string> {
  return sign(claims, ISSUER, SESSION_TTL_SECONDS);
}

/** Short-lived proof of a staff session for the socket handshake (D-21). */
export function signSocketTicket(claims: StaffClaims): Promise<string> {
  return sign(claims, SOCKET_ISSUER, SOCKET_TICKET_TTL_SECONDS);
}

/** Returns the claims, or null if the token is missing, expired, tampered with or malformed. */
export function verifyStaffToken(token: string | undefined): Promise<StaffClaims | null> {
  return verify(token, ISSUER);
}

export function verifySocketTicket(ticket: string | undefined): Promise<StaffClaims | null> {
  return verify(ticket, SOCKET_ISSUER);
}

async function verify(token: string | undefined, issuer: string): Promise<StaffClaims | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, secret, { issuer, algorithms: ['HS256'] });
    const { sub, clinicId, role, doctorId, pwv } = payload;
    if (typeof sub !== 'string' || typeof clinicId !== 'string') return null;
    if (role !== 'OWNER' && role !== 'RECEPTIONIST' && role !== 'DOCTOR') return null;
    return {
      sub,
      clinicId,
      role,
      doctorId: typeof doctorId === 'string' ? doctorId : null,
      ...(typeof pwv === 'string' ? { pwv } : {}),
    };
  } catch {
    return null;
  }
}

// ── OTP tickets (Phase 3.3, D-32) ─────────────────────────────────────────────

/** How long a verified phone may take tokens without a new code. */
export const OTP_TICKET_TTL_SECONDS = 10 * 60;
const otpSecret = new TextEncoder().encode(env.OTP_TICKET_SECRET);
/** Own issuer: a ticket is never a session or a socket ticket, and the other way round. */
const OTP_ISSUER = 'clinicq-otp';

/** Proof that `phone` (E.164) received and entered a code. Reusable until it expires (D-32). */
export function signOtpTicket(phone: string): Promise<string> {
  return new SignJWT({ phone })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(OTP_ISSUER)
    .setIssuedAt()
    .setExpirationTime(`${OTP_TICKET_TTL_SECONDS}s`)
    .sign(otpSecret);
}

/** The verified phone, or null if the ticket is missing, expired, forged or not an OTP ticket. */
export async function verifyOtpTicket(ticket: string | undefined): Promise<string | null> {
  if (!ticket) return null;
  try {
    const { payload } = await jwtVerify(ticket, otpSecret, {
      issuer: OTP_ISSUER,
      algorithms: ['HS256'],
    });
    return typeof payload.phone === 'string' ? payload.phone : null;
  } catch {
    return null;
  }
}
