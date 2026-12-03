import { WalkInInput, type WalkInResponse } from '@clinicq/shared';
import { Router } from 'express';
import { requireAuth, requireRole } from '../../middleware/auth';
import { assertDoctorInClinic, staffOf } from '../../middleware/scopeClinic';
import { routeParam } from '../../lib/params';
import { issueToken } from '../tokens/tokens.service';

/** Staff routes for a clinic's doctors. Mounted at /doctors. */
export function createDoctorsRouter() {
  const router = Router();
  router.use(requireAuth);

  // Receptionist adds a walk-in (F4). Skips opening hours and the daily limit; may be priority.
  router.post('/:id/tokens', requireRole('OWNER', 'RECEPTIONIST'), async (req, res) => {
    const staff = staffOf(req);
    const doctor = await assertDoctorInClinic(staff, routeParam(req, 'id'));
    const input = WalkInInput.parse(req.body);

    const result = await issueToken({
      doctorId: doctor.id,
      patientName: input.patientName,
      patientPhone: input.patientPhone ?? '',
      source: 'WALKIN',
      isPriority: input.isPriority,
      byStaff: { staffId: staff.id },
    });
    const body: WalkInResponse = result;
    res.status(result.existing ? 200 : 201).json(body);
  });

  return router;
}
