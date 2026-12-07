import { NextResponse, type NextRequest } from 'next/server';

/**
 * D-43: the `/api/*` rewrite (next.config.ts) reaches the backend from Vercel's IP, so the
 * backend's per-IP rate limits would see every patient as one visitor. This adds the visitor's
 * IP plus a shared secret; the backend trusts the IP only when the secret matches. Headers a
 * browser sends with these names are dropped, so they can't be spoofed through here.
 */
const SECRET_HEADER = 'x-clinicq-proxy-secret';
const CLIENT_IP_HEADER = 'x-clinicq-client-ip';

/** Vercel sets x-real-ip (and x-forwarded-for) itself, overwriting what the client sent. */
function clientIp(headers: Headers): string | null {
  const real = headers.get('x-real-ip')?.trim();
  if (real) return real;
  const first = headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return first || null;
}

export function proxy(request: NextRequest) {
  const headers = new Headers(request.headers);
  headers.delete(SECRET_HEADER);
  headers.delete(CLIENT_IP_HEADER);

  const secret = process.env.PROXY_SECRET;
  const ip = clientIp(request.headers);
  if (secret && ip) {
    headers.set(SECRET_HEADER, secret);
    headers.set(CLIENT_IP_HEADER, ip);
  }
  return NextResponse.next({ request: { headers } });
}

export const config = {
  matcher: '/api/:path*',
};
