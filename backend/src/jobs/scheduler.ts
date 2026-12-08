import cron from 'node-cron';
import { logger } from '../lib/logger';
import { captureError } from '../lib/sentry';
import { env } from '../config/env';
import { closeStaleQueues } from './closeStaleQueues';
import { ensureDemoClinic, resetDemoClinic } from './demoReset';
import { runRetention } from './retention';

/** Logs counts only, never phones (D-38). A failed run is logged; the next run retries. */
async function run(name: string, job: () => Promise<{ ran: boolean; result?: unknown }>) {
  try {
    const res = await job();
    if (!res.ran) logger.debug({ job: name }, 'job skipped: another instance holds the lock');
    else logger.info({ job: name, ...(res.result as object) }, 'job done');
  } catch (err) {
    logger.error({ err, job: name }, 'job failed');
    captureError(err, { job: name });
  }
}

/** Starts the housekeeping jobs (Phase 4.5, D-38). Returns a stop function for shutdown. */
export function startJobs() {
  const tasks = [
    // Hourly, not every 5 min (D-38, changed 2026-12-08): Neon suspends an idle database after
    // 5 min, and a 5-min job would keep it awake around the clock (Free plan: 100 CU-hours/month).
    cron.schedule('5 * * * *', () => run('closeStaleQueues', () => closeStaleQueues()), {
      name: 'closeStaleQueues',
      noOverlap: true,
    }),
    cron.schedule('0 3 * * *', () => run('retention', () => runRetention()), {
      name: 'retention',
      timezone: 'Asia/Kolkata',
      noOverlap: true,
    }),
    // The public demo only (D-49): visitors' changes are undone every night.
    ...(env.DEMO_RESET
      ? [
          cron.schedule('30 2 * * *', () => run('demoReset', () => resetDemoClinic()), {
            name: 'demoReset',
            timezone: 'Asia/Kolkata',
            noOverlap: true,
          }),
        ]
      : []),
  ];
  // Catch up at boot: a server that slept through midnight closes yesterday's queues now.
  void run('closeStaleQueues', () => closeStaleQueues());
  if (env.DEMO_RESET) void run('demoReset', () => ensureDemoClinic());
  return async () => {
    await Promise.all(tasks.map((t) => t.stop()));
  };
}
