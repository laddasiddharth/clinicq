import { type AuthResponse, LoginInput } from '@clinicq/shared';
import { Router } from 'express';
import { env } from '../../config/env';
import { unauthorized } from '../../lib/errors';
import { signStaffToken } from '../../lib/jwt';
import { requireAuth, sessionCookieOptions } from '../../middleware/auth';
import { createRateLimiter, type RateLimitOptions } from '../../middleware/rateLimit';
import { staffOf } from '../../middleware/scopeClinic';
import { getProfile, login } from './auth.service';

export function createAuthRouter(rateLimits: RateLimitOptions = {}) {
  const router = Router();

  const loginLimiter = createRateLimiter(
    {
      windowMs: 15 * 60 * 1000,
      limit: 10,
      message: 'Too many login attempts. Please wait 15 minutes and try again.',
    },
    rateLimits,
  );

  router.post('/login', loginLimiter, async (req, res) => {
    const { email, password } = LoginInput.parse(req.body);
    const staff = await login(email, password);
    const token = await signStaffToken({
      sub: staff.id,
      clinicId: staff.clinicId,
      role: staff.role,
      doctorId: staff.doctorId,
    });
    res.cookie(env.COOKIE_NAME, token, sessionCookieOptions);
    const body: AuthResponse = { staff };
    res.json(body);
  });

  router.post('/logout', (_req, res) => {
    const { maxAge: _maxAge, ...clearOptions } = sessionCookieOptions;
    res.clearCookie(env.COOKIE_NAME, clearOptions);
    res.status(204).end();
  });

  router.get('/me', requireAuth, async (req, res) => {
    const staff = await getProfile(staffOf(req).id);
    if (!staff) throw unauthorized();
    const body: AuthResponse = { staff };
    res.json(body);
  });

  return router;
}
