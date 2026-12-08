/**
 * Scrubbing for error reports sent to Sentry (D-45). Both apps run every event, breadcrumb and
 * URL through these before anything leaves the process.
 *
 * - Token ids are a patient's only credential (D-09): `/t/<uuid>` → `/t/:id`.
 * - Telegram bot tokens live in the Bot API's URLs: `/bot123:ABC/` → `/bot[redacted]/`.
 * - Phone numbers (rule 7): any Indian mobile, with or without +91 / 91 / 0.
 * - JWTs (sessions, OTP and socket tickets).
 */
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const BOT_TOKEN = /bot\d+:[\w-]+/g;
const JWT = /eyJ[\w-]+\.[\w-]+\.[\w-]+/g;
const PHONE = /(?<![\w+])(?:\+?91[\s-]?|0)?[6-9]\d{9}(?!\d)/g;

export function scrubText(text: string): string {
  return text
    .replace(BOT_TOKEN, 'bot[redacted]')
    .replace(JWT, '[jwt]')
    .replace(UUID, ':id')
    .replace(PHONE, '[phone]');
}

/** `scrubText` plus no query string or fragment (they can carry tickets or phones). */
export function scrubUrl(url: string): string {
  const cut = url.search(/[?#]/);
  return scrubText(cut === -1 ? url : url.slice(0, cut));
}

/**
 * Scrub every string inside an error event or breadcrumb (messages, exception values, URLs,
 * breadcrumb data). Keys named like `url` also lose their query string. Returns a copy.
 */
export function scrubDeep<T>(value: T, depth = 0, key = ''): T {
  if (typeof value === 'string') {
    return (/^(from|to|href)$|url$/i.test(key) ? scrubUrl(value) : scrubText(value)) as T;
  }
  if (depth > 10 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => scrubDeep(v, depth + 1, key)) as T;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) out[k] = scrubDeep(v, depth + 1, k);
  return out as T;
}
