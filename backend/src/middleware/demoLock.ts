import type { NextFunction, Request, Response } from 'express';
import { prisma } from '../db/prisma';
import { AppError } from '../lib/errors';
import { staffOf } from './scopeClinic';

/**
 * In the public demo clinic (D-49) staff accounts and clinic details can't change: its login is
 * published, and one visitor must not lock the others out or put words on its pages until the
 * nightly reset. Reads pass. Use after `requireAuth`.
 */
export async function blockDemoChanges(req: Request, _res: Response, next: NextFunction) {
  if (req.method === 'GET' || req.method === 'HEAD') return next();
  const clinic = await prisma.clinic.findUnique({
    where: { id: staffOf(req).clinicId },
    select: { isDemo: true },
  });
  if (clinic?.isDemo) {
    throw new AppError(
      'DEMO_LOCKED',
      403,
      "This is the demo clinic: staff accounts and clinic details can't be changed. Everything else works, and it resets every night.",
    );
  }
  next();
}
