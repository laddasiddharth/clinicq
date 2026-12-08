import {
  type ClinicMeResponse,
  RegisterClinicInput,
  type RegisterClinicResponse,
  UpdateClinicInput,
} from '@clinicq/shared';
import { Router } from 'express';
import { AppError } from '../../lib/errors';
import { requireAuth, requireRole } from '../../middleware/auth';
import { blockDemoChanges } from '../../middleware/demoLock';
import { createRateLimiter, type RateLimitOptions } from '../../middleware/rateLimit';
import { staffOf } from '../../middleware/scopeClinic';
import { getProfile } from '../auth/auth.service';
import { startSession } from '../auth/session';
import { getMyClinic, registerClinic, updateMyClinic } from './clinics.service';

/** Clinic signup (public) and the owner's own clinic. Mounted at /clinics. */
export function createClinicsRouter(rateLimits: RateLimitOptions = {}) {
  const router = Router();

  const registerLimiter = createRateLimiter(
    {
      name: 'register',
      windowMs: 60 * 60 * 1000,
      limit: 5,
      message: 'Too many sign-ups from this network. Please try again in an hour.',
    },
    rateLimits,
  );

  // Public: create a clinic and its OWNER, then log the owner in (Phase 4.1, D-35).
  router.post('/', registerLimiter, async (req, res) => {
    const input = RegisterClinicInput.parse(req.body);
    const staffId = await registerClinic(input);
    const staff = await getProfile(staffId);
    if (!staff) throw new AppError('INTERNAL', 500, 'Account was not created');
    await startSession(res, staff);
    const body: RegisterClinicResponse = { staff };
    res.status(201).json(body);
  });

  router.get('/me', requireAuth, async (req, res) => {
    const body: ClinicMeResponse = await getMyClinic(staffOf(req).clinicId);
    res.json(body);
  });

  router.patch('/me', requireAuth, requireRole('OWNER'), blockDemoChanges, async (req, res) => {
    const input = UpdateClinicInput.parse(req.body);
    const body: ClinicMeResponse = await updateMyClinic(staffOf(req).clinicId, input);
    res.json(body);
  });

  return router;
}
