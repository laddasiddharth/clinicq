import { createServer } from 'node:http';
import { createApp } from './app';
import { env } from './config/env';
import { prisma } from './db/prisma';
import { logger } from './lib/logger';
import { startTelegramPolling } from './notifications/telegram.bot';
import { attachRealtime } from './realtime/io';

const app = createApp();
const httpServer = createServer(app);

const io = attachRealtime(httpServer);

// Patients link Telegram alerts through the bot (3.5, D-34). Only one process may poll a bot.
const telegram =
  env.NOTIFIER === 'telegram' && env.TELEGRAM_BOT_TOKEN
    ? startTelegramPolling(env.TELEGRAM_BOT_TOKEN)
    : null;

httpServer.listen(env.PORT, () => {
  logger.info(`ClinicQ backend listening on http://localhost:${env.PORT}`);
});

async function shutdown(signal: string) {
  logger.info(`${signal} received, shutting down`);
  io.close();
  await telegram?.stop();
  httpServer.close();
  await prisma.$disconnect();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
