// Browser error tracking (D-45). Off unless NEXT_PUBLIC_SENTRY_DSN was set at build time; then
// the SDK and our scrubber load as their own chunks after the page, so patient pages don't pay
// ~100 KB up front (Lighthouse, 5.2). Errors in the first moments before that are not reported.
const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;
if (dsn) {
  void Promise.all([import('@sentry/nextjs'), import('./lib/sentry')]).then(
    ([Sentry, { sentryOptions }]) =>
      Sentry.init(sentryOptions(dsn, process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT)),
  );
}
