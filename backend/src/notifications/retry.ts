import { env } from '../config/env';
import { prisma } from '../db/prisma';
import { logger } from '../lib/logger';
import { getNotifier, type Notifier } from './notifier';
import { almostTurnMessage } from './templates';
import { telegramText } from './telegramText';

/**
 * A notification to deliver, shaped like a queue job so QueueForge (or any job runner) can take
 * over later: it carries ids, not message text, and each attempt re-reads the token.
 */
export interface NotifyJob {
  type: 'ALMOST_TURN';
  tokenId: string;
  /** 0 for the first send, 1–3 for retries. */
  attempt: number;
}

/** D-30: first send now, then retries after 1 s, 5 s and 30 s; then NOTIFY_FAILED. */
export const RETRY_DELAYS_MS = [1_000, 5_000, 30_000] as const;

export type NotifyOutcome = 'SENT' | 'RETRY' | 'FAILED' | 'SKIPPED';

export interface NotifyDeps {
  notifier?: Notifier;
  /** How a retry is scheduled. Default: in-process `setTimeout` (lost on restart, by design). */
  schedule?: (job: NotifyJob, delayMs: number) => void;
}

const defaultSchedule = (job: NotifyJob, delayMs: number) => {
  setTimeout(() => void runNotifyJob(job), delayMs).unref();
};

/** Start delivering a notification without waiting for it (after the DB commit). */
export function enqueueNotify(job: Omit<NotifyJob, 'attempt'>, deps: NotifyDeps = {}): void {
  (deps.schedule ?? defaultSchedule)({ ...job, attempt: 0 }, 0);
}

/**
 * One delivery attempt. Re-checks the token every time (D-30): only a WAITING token with a
 * reachable address gets a message, so a patient who cancelled or was skipped between retries
 * hears nothing more. Never throws.
 */
export async function runNotifyJob(job: NotifyJob, deps: NotifyDeps = {}): Promise<NotifyOutcome> {
  const notifier = deps.notifier ?? getNotifier();
  const schedule = deps.schedule ?? defaultSchedule;
  const log = { type: job.type, tokenId: job.tokenId, attempt: job.attempt };

  try {
    const token = await prisma.token.findUnique({
      where: { id: job.tokenId },
      select: {
        id: true,
        tokenNo: true,
        status: true,
        patientPhone: true,
        notifyChannel: true,
        notifyAddress: true,
        lang: true,
        queueDay: {
          select: { doctor: { select: { name: true, clinic: { select: { isDemo: true } } } } },
        },
      },
    });
    if (!token || token.status !== 'WAITING') {
      logger.info({ ...log, status: token?.status ?? 'MISSING' }, 'NOTIFY_SKIPPED');
      return 'SKIPPED';
    }

    // Telegram reaches only patients who linked the bot from their token page (D-34).
    const to =
      notifier.channel === 'telegram'
        ? token.notifyChannel === 'TELEGRAM'
          ? (token.notifyAddress ?? '')
          : ''
        : token.patientPhone;
    // The public demo's phones are made up and anyone can run its queue: never text them (D-52).
    if (notifier.channel !== 'telegram' && token.queueDay.doctor.clinic.isDemo) {
      logger.info({ ...log, reason: 'demo clinic' }, 'NOTIFY_SKIPPED');
      return 'SKIPPED';
    }
    if (!to || to === 'redacted') {
      logger.info({ ...log, reason: 'no address' }, 'NOTIFY_SKIPPED');
      return 'SKIPPED';
    }

    const link = `${env.WEB_URL}/t/${token.id}`;
    // Telegram speaks the patient's language; SMS keeps the one English DLT template (D-47).
    const message =
      notifier.channel === 'telegram'
        ? (() => {
            const text = telegramText(token.lang);
            return text.almostTurn(text.who(token.tokenNo, token.queueDay.doctor.name), link);
          })()
        : almostTurnMessage({
            tokenNo: token.tokenNo,
            doctorName: token.queueDay.doctor.name,
            link,
          });
    const res = await notifier.send(to, message, job.type);
    if (res.ok) {
      logger.info({ ...log, providerId: res.providerId }, 'NOTIFY_SENT');
      return 'SENT';
    }
    return retryOrFail(job, schedule, res.error ?? 'send failed');
  } catch (err) {
    return retryOrFail(job, schedule, err instanceof Error ? err.message : String(err));
  }
}

function retryOrFail(
  job: NotifyJob,
  schedule: (job: NotifyJob, delayMs: number) => void,
  error: string,
): NotifyOutcome {
  const delay = RETRY_DELAYS_MS[job.attempt];
  if (delay !== undefined) {
    logger.warn(
      { type: job.type, tokenId: job.tokenId, attempt: job.attempt, error },
      'NOTIFY_RETRY',
    );
    schedule({ ...job, attempt: job.attempt + 1 }, delay);
    return 'RETRY';
  }
  logger.error(
    { type: job.type, tokenId: job.tokenId, attempt: job.attempt, error },
    'NOTIFY_FAILED',
  );
  return 'FAILED';
}
