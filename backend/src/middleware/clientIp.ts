import { createHash, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import type { RequestHandler } from 'express';

/** Set by the frontend's proxy.ts on every `/api/*` request (D-43). Lowercase: Node's keys. */
export const PROXY_SECRET_HEADER = 'x-clinicq-proxy-secret';
export const CLIENT_IP_HEADER = 'x-clinicq-client-ip';

const digest = (s: string) => createHash('sha256').update(s).digest();

/**
 * Behind the Vercel `/api` rewrite every request arrives from Vercel's IP, so per-IP rate
 * limits would put all patients in one bucket. The frontend's proxy sends the visitor's IP
 * with a shared secret; when the secret matches, that IP becomes `req.ip` (D-43). Both
 * headers are removed either way, so the secret never reaches a handler or a log line.
 */
export function trustedClientIp(secret: string | undefined): RequestHandler {
  const expected = secret ? digest(secret) : null;
  return (req, _res, next) => {
    const sent = req.headers[PROXY_SECRET_HEADER];
    const clientIp = req.headers[CLIENT_IP_HEADER];
    delete req.headers[PROXY_SECRET_HEADER];
    delete req.headers[CLIENT_IP_HEADER];

    if (
      expected &&
      typeof sent === 'string' &&
      typeof clientIp === 'string' &&
      isIP(clientIp) !== 0 &&
      timingSafeEqual(digest(sent), expected)
    ) {
      // req.ip is a getter on Express's request prototype; shadow it on this request.
      Object.defineProperty(req, 'ip', { value: clientIp, configurable: true, enumerable: true });
    }
    next();
  };
}
