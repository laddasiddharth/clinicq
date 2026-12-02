import { PrismaClient } from '@prisma/client';
import { env } from '../config/env';

// One client per process; reused across tsx watch reloads in dev.
const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
  });

if (env.NODE_ENV !== 'production') globalForPrisma.prisma = prisma;

/** Transaction client type, for services that run inside `prisma.$transaction`. */
export type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];
