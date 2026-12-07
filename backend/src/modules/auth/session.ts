import type { StaffProfile } from '@clinicq/shared';
import type { Response } from 'express';
import { env } from '../../config/env';
import { signStaffToken } from '../../lib/jwt';
import { sessionCookieOptions } from '../../middleware/auth';

/** Log a staff member in: sign the session JWT and set it as the session cookie. */
export async function startSession(res: Response, staff: StaffProfile) {
  const token = await signStaffToken({
    sub: staff.id,
    clinicId: staff.clinicId,
    role: staff.role,
    doctorId: staff.doctorId,
  });
  res.cookie(env.COOKIE_NAME, token, sessionCookieOptions);
}
