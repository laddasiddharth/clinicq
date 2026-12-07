import {
  DoctorHoursInput,
  type DoctorHoursResponse,
  DoctorInput,
  DoctorUpdateInput,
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
import {
  createDoctor,
  getHours,
  listDoctors,
  markAbsent,
  replaceHours,
  updateDoctor,
} from './doctors.service';

/** Staff routes for a clinic's doctors. Mounted at /doctors. */
export function createDoctorsRouter() {
  const router = Router();
  router.use(requireAuth);

  const owner = requireRole('OWNER');

  // Doctors of my clinic (panel picker, admin list), with hours set and today's status.
  router.get('/', async (req, res) => {
    const doctors: StaffDoctor[] = await listDoctors(staffOf(req).clinicId);
    res.json({ doctors });
  });

  // Admin (4.2, D-36): owner only.
  router.post('/', owner, async (req, res) => {
    const input = DoctorInput.parse(req.body);
    const doctor: StaffDoctor = await createDoctor(staffOf(req).clinicId, input);
    res.status(201).json({ doctor });
  });

  router.patch('/:id', owner, async (req, res) => {
    const doctor = await assertDoctorInClinic(staffOf(req), routeParam(req, 'id'));
    const input = DoctorUpdateInput.parse(req.body);
    res.json({ doctor: await updateDoctor(doctor.id, input) });
  });

  // Soft delete: hidden from patients, history kept.
  router.delete('/:id', owner, async (req, res) => {
    const doctor = await assertDoctorInClinic(staffOf(req), routeParam(req, 'id'));
    res.json({ doctor: await updateDoctor(doctor.id, { isActive: false }) });
  });

  router.get('/:id/hours', owner, async (req, res) => {
    const doctor = await assertDoctorInClinic(staffOf(req), routeParam(req, 'id'));
    const body: DoctorHoursResponse = await getHours(doctor);
    res.json(body);
  });

  router.put('/:id/hours', owner, async (req, res) => {
    const doctor = await assertDoctorInClinic(staffOf(req), routeParam(req, 'id'));
    const input = DoctorHoursInput.parse(req.body);
    const body: DoctorHoursResponse = await replaceHours(doctor, input);
    res.json(body);
  });

  // "Absent today": close today's queue before it starts (D-36). Desk roles.
  router.post('/:id/absent', requireRole('OWNER', 'RECEPTIONIST'), async (req, res) => {
    const staff = staffOf(req);
    const doctor = await assertDoctorInClinic(staff, routeParam(req, 'id'));
    const clinic = await prisma.clinic.findUnique({
      where: { id: doctor.clinicId },
      select: { timezone: true },
    });
    if (!clinic) throw notFound('Clinic');
    const result = await markAbsent({
      doctorId: doctor.id,
      timezone: clinic.timezone,
      staffId: staff.id,
    });
    if (result.changed) afterQueueChange(result.queueDayId); // after commit (D-20, D-31)
    const body: StaffQueueSnapshot = await buildStaffSnapshot(prisma, result.queueDayId);
    res.json(body);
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
