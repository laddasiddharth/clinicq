import { withSentryConfig } from '@sentry/nextjs/config';
import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';

// Patient pages and the TV in en / te / hi, locale from a cookie, no locale in URLs (D-47).
// precompile: ICU messages are compiled at build time, so pages don't ship the ICU parser.
const withNextIntl = createNextIntlPlugin({
  requestConfig: './src/i18n/request.ts',
  experimental: {
    messages: { format: 'json', path: './messages', locales: 'infer', precompile: true },
  },
});

// Backend origin. Requests to /api/* are proxied there so staff cookies stay first-party (D-13).
const API_ORIGIN = process.env.API_ORIGIN ?? 'http://localhost:4000';

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      '*.css': {
        loaders: ['@tailwindcss/turbopack'],
        as: '*.css',
      },
    },
  },
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${API_ORIGIN}/:path*` }];
  },
  async headers() {
    // A token link is the patient's credential (D-09) and staff pages are private: keep both
    // out of search results even if a link gets posted somewhere.
    const noindex = [{ key: 'X-Robots-Tag', value: 'noindex, nofollow' }];
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          // Nothing here is meant to be framed; stops clickjacking of the staff panel.
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
        ],
      },
      ...['/t/:path*', '/panel', '/doctor', '/admin/:path*', '/reports', '/login'].map(
        (source) => ({ source, headers: noindex }),
      ),
    ];
  },
};

// Error tracking (D-45). Source maps are uploaded only when SENTRY_AUTH_TOKEN is set (Vercel
// build env), so local and CI builds need no Sentry account.
const sentryAuthToken = process.env.SENTRY_AUTH_TOKEN;
export default withSentryConfig(withNextIntl(nextConfig), {
  org: process.env.SENTRY_ORG,
  project: process.env.SENTRY_PROJECT,
  authToken: sentryAuthToken,
  silent: !process.env.CI,
  telemetry: false,
  sourcemaps: sentryAuthToken ? { deleteSourcemapsAfterUpload: true } : { disable: true },
});
