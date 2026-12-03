/**
 * Values for raw SQL that must not depend on the database server's timezone.
 *
 * Prisma stores DateTime as `timestamp(3)` (no time zone) holding UTC. A JS Date passed to
 * $queryRaw is sent as a timestamp *with* time zone, which Postgres converts using the
 * session's TimeZone setting — Asia/Calcutta on a typical Indian dev machine, UTC in CI.
 * Passing UTC text and casting it avoids that conversion entirely.
 *
 * Usage:  tx.$executeRaw`UPDATE tokens SET done_at = ${sqlTimestamp(now)}::timestamp ...`
 *         tx.$queryRaw`... WHERE date < ${sqlDate(today)}::date`
 */

/** "2026-12-03T10:15:00.000" — UTC wall time, no offset; cast with ::timestamp. */
export function sqlTimestamp(d: Date): string {
  return d.toISOString().slice(0, 23);
}

/** "2026-12-03" from a Date at UTC midnight (as `clinicToday()` returns); cast with ::date. */
export function sqlDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}
