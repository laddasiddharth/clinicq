import {
  ResetPasswordInput,
  type StaffListResponse,
  StaffInput,
  type StaffMember,
  StaffUpdateInput,
} from '@clinicq/shared';
import { Router } from 'express';
import { routeParam } from '../../lib/params';
import { requireAuth, requireRole } from '../../middleware/auth';
import { blockDemoChanges } from '../../middleware/demoLock';
import { assertStaffInClinic, staffOf } from '../../middleware/scopeClinic';
import { addStaff, listStaff, resetPassword, updateStaff } from './staff.service';

/** Staff accounts of my clinic (Phase 4.2, D-36). Owner only. Mounted at /staff. */
export function createStaffRouter() {
  const router = Router();
  router.use(requireAuth, requireRole('OWNER'), blockDemoChanges); // demo: read only (D-49)

  router.get('/', async (req, res) => {
    const body: StaffListResponse = { staff: await listStaff(staffOf(req).clinicId) };
    res.json(body);
  });

  router.post('/', async (req, res) => {
    const input = StaffInput.parse(req.body);
    const member: StaffMember = await addStaff(staffOf(req), input);
    res.status(201).json({ member });
  });

  router.patch('/:id', async (req, res) => {
    const owner = staffOf(req);
    const member = await assertStaffInClinic(owner, routeParam(req, 'id'));
    const input = StaffUpdateInput.parse(req.body);
    res.json({ member: await updateStaff(owner, member, input) });
  });

  // Deactivate (accounts are never deleted: events keep their actor).
  router.delete('/:id', async (req, res) => {
    const owner = staffOf(req);
    const member = await assertStaffInClinic(owner, routeParam(req, 'id'));
    res.json({ member: await updateStaff(owner, member, { isActive: false }) });
  });

  router.post('/:id/password', async (req, res) => {
    const owner = staffOf(req);
    const member = await assertStaffInClinic(owner, routeParam(req, 'id'));
    const { password } = ResetPasswordInput.parse(req.body);
    await resetPassword(owner, member.id, password);
    res.status(204).end();
  });

  return router;
}
