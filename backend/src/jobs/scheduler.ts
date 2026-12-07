import cron from 'node-cron';
import { logger } from '../lib/logger';
import { closeStaleQueues } from './closeStaleQueues';
import { runRetention } from './retention';

/** Logs counts only, never phones (D-38). A failed run is logged; the next run retries. */
async function run(name: string, job: () => Promise<{ ran: boolean; result?: unknown }>) {
  try {
    const res = await job();
    if (!res.ran) logger.debug({ job: name }, 'job skipped: another instance holds the lock');
    else logger.info({ job: name, ...(res.result as object) }, 'job done');
  } catch (err) {
    logger.error({ err, job: name }, 'job failed');
  }
}

/** Starts the housekeeping jobs (Phase 4.5, D-38). Returns a stop function for shutdown. */
export function startJobs() {
  const tasks = [
    cron.schedule('*/5 * * * *', () => run('closeStaleQueues', () => closeStaleQueues()), {
      name: 'closeStaleQueues',
      noOverlap: true,
    }),
    cron.schedule('0 3 * * *', () => run('retention', () => runRetention()), {
      name: 'retention',
      timezone: 'Asia/Kolkata',
      noOverlap: true,
    }),
  ];
  // Catch up at boot: a server that slept through midnight closes yesterday's queues now.
  void run('closeStaleQueues', () => closeStaleQueues());
  return async () => {
    await Promise.all(tasks.map((t) => t.stop()));
  };
}
