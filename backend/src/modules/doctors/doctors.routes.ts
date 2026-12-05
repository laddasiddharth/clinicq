import {
  type StaffDoctor,
  type StaffQueueSnapshot,
  WalkInInput,
  type WalkInResponse,
} from '@clinicq/shared';
import { Router } from 'express';
import { prisma } from '../../db/prisma';
import { notFound } from '../../lib/errors';
import { routeParam } from '../../lib/params';
import { requireAuth, requireRole } from '../../middleware/auth';
import { assertDoctorInClinic, staffOf } from '../../middleware/scopeClinic';
import { openToday } from '../queues/queues.service';
import { buildStaffSnapshot } from '../queues/queues.snapshot';
import { issueToken } from '../tokens/tokens.service';
import { afterQueueChange } from '../queues/queues.after';

/** Staff routes for a clinic's doctors. Mounted at /doctors. */
export function createDoctorsRouter() {
  const router = Router();
  router.use(requireAuth);

  // Doctors of my clinic, for the panel's doctor picker.
  router.get('/', async (req, res) => {
    const staff = staffOf(req);
    const doctors: StaffDoctor[] = await prisma.doctor.findMany({
      where: { clinicId: staff.clinicId },
      select: {
        id: true,
        name: true,
        specialty: true,
        isActive: true,
        dailyTokenLimit: true,
        avgConsultMinutes: true,
      },
      orderBy: { name: 'asc' },
    });
    res.json({ doctors });
  });

  // Today's queue for a doctor (created on first use, D-10).
  router.get('/:id/today', async (req, res) => {
    const staff = staffOf(req);
    const doctor = await assertDoctorInClinic(staff, routeParam(req, 'id'));
    const clinic = await prisma.clinic.findUnique({
      where: { id: doctor.clinicId },
      select: { timezone: true },
    });
    if (!clinic) throw notFound('Clinic');
    const queueDay = await openToday({ doctorId: doctor.id, timezone: clinic.timezone });
    const body: StaffQueueSnapshot = await buildStaffSnapshot(prisma, queueDay.id);
    res.json(body);
  });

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
    if (!result.existing) afterQueueChange(result.token.queueDayId); // after commit (D-20, D-31)
    const body: WalkInResponse = {
      ...result,
      snapshot: await buildStaffSnapshot(prisma, result.token.queueDayId),
    };
    res.status(result.existing ? 200 : 201).json(body);
  });

  return router;
}
