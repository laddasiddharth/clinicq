/** Host names that only mean "this computer". */
const isLocal = (h: string) => h === 'localhost' || h === '127.0.0.1' || h === '[::1]';

/**
 * Origin patients should open (D-29): NEXT_PUBLIC_WEB_URL, except that a localhost value is
 * swapped for the page's own origin when the page was opened by LAN address, so a QR printed in
 * development still works on a phone. Browser only.
 */
export function publicWebOrigin(): string {
  const configured = process.env.NEXT_PUBLIC_WEB_URL || window.location.origin;
  const url = new URL(configured);
  if (isLocal(url.hostname) && !isLocal(window.location.hostname)) return window.location.origin;
  return url.origin;
}

/** The take-a-token link for a clinic: `${WEB_URL}/c/${slug}`. */
export function clinicLink(slug: string): string {
  return `${publicWebOrigin()}/c/${encodeURIComponent(slug)}`;
}
