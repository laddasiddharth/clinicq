import { maskPhone } from '@clinicq/shared';
import { logger } from '../lib/logger';
import type { Notifier } from './notifier';

/**
 * Prints messages instead of sending them. Development: recipient and full text, so you can
 * read OTPs in the terminal (rule 10 in docs/ARCHITECTURE.md allows exactly this). Production: masked phone
 * and the message kind only — the text may hold an OTP (D-30).
 */
export function createConsoleNotifier({ production }: { production: boolean }): Notifier {
  return {
    channel: 'console',
    async send(to, message, kind) {
      if (production) {
        logger.info({ to: maskPhone(to), kind }, 'NOTIFY_CONSOLE');
      } else {
        logger.info({ to, kind, message }, 'NOTIFY_CONSOLE');
      }
      return { ok: true };
    },
  };
}
