import type { StaffRole } from '@clinicq/shared';
import type { CookieOptions, Request, RequestHandler } from 'express';
import { env } from '../config/env';
import { prisma } from '../db/prisma';
import { forbidden, unauthorized } from '../lib/errors';
import { SESSION_TTL_SECONDS, verifyStaffToken } from '../lib/jwt';
import { passwordVersion } from '../lib/password';

/**
 * The frontend reaches the API through its own /api rewrite (D-13), so the cookie is
 * first-party: SameSite=Lax is enough. Secure in production only so localhost works over http.
 */
export const sessionCookieOptions: CookieOptions = {
  httpOnly: true,
  sameSite: 'lax',
  secure: env.NODE_ENV === 'production',
  path: '/',
  maxAge: SESSION_TTL_SECONDS * 1000,
};

export function readSessionCookie(req: Request): string | undefined {
  const value: unknown = req.cookies?.[env.COOKIE_NAME];
  return typeof value === 'string' ? value : undefined;
}

/**
 * Rejects with 401 unless a valid staff session cookie is present; sets `req.staff`.
 * Re-reads the staff row on every request (D-36): a deactivated account, a role change or a
 * password reset takes effect at once instead of when the 12 h session runs out. Role, clinic
 * and doctor come from the database, not the token.
 */
export const requireAuth: RequestHandler = async (req, _res, next) => {
  const claims = await verifyStaffToken(readSessionCookie(req));
  if (!claims) return next(unauthorized());
  const staff = await prisma.staff.findUnique({
    where: { id: claims.sub },
    select: { clinicId: true, role: true, doctorId: true, isActive: true, passwordHash: true },
  });
  if (!staff || !staff.isActive || claims.pwv !== passwordVersion(staff.passwordHash)) {
    return next(unauthorized());
  }
  req.staff = {
    id: claims.sub,
    clinicId: staff.clinicId,
    role: staff.role,
    doctorId: staff.doctorId,
  };
  next();
};

/** Use after `requireAuth`. Rejects with 403 when the staff member's role is not listed. */
export function requireRole(...roles: StaffRole[]): RequestHandler {
  return (req, _res, next) => {
    if (!req.staff) return next(unauthorized());
    if (!roles.includes(req.staff.role)) return next(forbidden());
    next();
  };
}
