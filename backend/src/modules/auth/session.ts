import type { StaffProfile } from '@clinicq/shared';
import type { Response } from 'express';
import { env } from '../../config/env';
import { prisma } from '../../db/prisma';
import { unauthorized } from '../../lib/errors';
import { signStaffToken } from '../../lib/jwt';
import { passwordVersion } from '../../lib/password';
import { sessionCookieOptions } from '../../middleware/auth';

/** The session JWT for a staff member, tied to their current password (D-36). */
export async function sessionTokenFor(staff: StaffProfile): Promise<string> {
  const row = await prisma.staff.findUnique({
    where: { id: staff.id },
    select: { passwordHash: true },
  });
  if (!row) throw unauthorized();
  return signStaffToken({
    sub: staff.id,
    clinicId: staff.clinicId,
    role: staff.role,
    doctorId: staff.doctorId,
    pwv: passwordVersion(row.passwordHash),
  });
}

/** Log a staff member in: sign the session JWT and set it as the session cookie. */
export async function startSession(res: Response, staff: StaffProfile) {
  res.cookie(env.COOKIE_NAME, await sessionTokenFor(staff), sessionCookieOptions);
}
