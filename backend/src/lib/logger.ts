import { pino } from 'pino';
import { env } from '../config/env';

export const logger = pino({
  level: env.LOG_LEVEL ?? (env.NODE_ENV === 'test' ? 'silent' : 'info'),
  redact: [
    'req.headers.cookie',
    'req.headers.authorization',
    'req.headers["x-clinicq-proxy-secret"]',
    '*.patientPhone',
    '*.password',
  ],
  transport:
    env.NODE_ENV === 'development'
      ? { target: 'pino-pretty', options: { colorize: true, ignore: 'pid,hostname' } }
      : undefined,
});
