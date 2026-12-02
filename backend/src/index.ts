import { createServer } from 'node:http';
import type { ClientToServerEvents, ServerToClientEvents } from '@clinicq/shared';
import { Server } from 'socket.io';
import { createApp } from './app';
import { env } from './config/env';
import { prisma } from './db/prisma';
import { logger } from './lib/logger';

const app = createApp();
const httpServer = createServer(app);

export const io = new Server<ClientToServerEvents, ServerToClientEvents>(httpServer, {
  cors: { origin: env.WEB_ORIGIN, credentials: true },
});

// Phase 2: join/leave handlers and broadcasts live in src/realtime/.
io.on('connection', (socket) => {
  logger.debug({ id: socket.id }, 'socket connected');
});

httpServer.listen(env.PORT, () => {
  logger.info(`ClinicQ backend listening on http://localhost:${env.PORT}`);
});

async function shutdown(signal: string) {
  logger.info(`${signal} received, shutting down`);
  io.close();
  httpServer.close();
  await prisma.$disconnect();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
