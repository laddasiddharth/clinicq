// First: error tracking starts before anything else loads (D-45; no-op without SENTRY_DSN).
import { flushSentry } from './lib/sentry';
import { createServer } from 'node:http';
import { createApp } from './app';
import { env } from './config/env';
import { prisma } from './db/prisma';
import { startJobs } from './jobs/scheduler';
import { logger } from './lib/logger';
import { closeSharedRedis } from './lib/redis';
import { startTelegramPolling } from './notifications/telegram.bot';
import { attachRealtime } from './realtime/io';

const app = createApp();
const httpServer = createServer(app);

// Several instances (4.6, D-39): REDIS_URL shares socket rooms and rate limits between them.
const io = attachRealtime(httpServer, { redisUrl: env.REDIS_URL });
logger.info(env.REDIS_URL ? 'redis: shared rooms and rate limits' : 'redis: off (one process)');

// Patients link Telegram alerts through the bot (3.5, D-34). Only one process may poll a bot:
// with several instances, TELEGRAM_POLLING=false on all but one (D-39). Sending works anywhere.
const telegram =
  env.NOTIFIER === 'telegram' && env.TELEGRAM_POLLING && env.TELEGRAM_BOT_TOKEN
    ? startTelegramPolling(env.TELEGRAM_BOT_TOKEN)
    : null;

// Housekeeping (4.5, D-38). Safe on several instances: each run takes an advisory lock.
const stopJobs = env.JOBS_ENABLED ? startJobs() : null;

httpServer.listen(env.PORT, () => {
  logger.info(`ClinicQ backend listening on http://localhost:${env.PORT}`);
});

async function shutdown(signal: string) {
  logger.info(`${signal} received, shutting down`);
  io.close();
  await io.redisAdapter?.close();
  await closeSharedRedis();
  await stopJobs?.();
  await telegram?.stop();
  httpServer.close();
  await prisma.$disconnect();
  await flushSentry();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
