import { ReportsQuery, type ReportsResponse } from '@clinicq/shared';
import { Router } from 'express';
import { requireAuth, requireRole } from '../../middleware/auth';
import { assertDoctorInClinic, staffOf } from '../../middleware/scopeClinic';
import { getReport } from './reports.service';

/** Owner reports (Phase 4.4, D-37). Mounted at /clinics/me/reports. */
export function createReportsRouter() {
  const router = Router();
  router.use(requireAuth, requireRole('OWNER'));

  router.get('/', async (req, res) => {
    const staff = staffOf(req);
    const query = ReportsQuery.parse(req.query);
    if (query.doctorId) await assertDoctorInClinic(staff, query.doctorId);
    const body: ReportsResponse = await getReport(staff.clinicId, query);
    res.json(body);
  });

  return router;
}
