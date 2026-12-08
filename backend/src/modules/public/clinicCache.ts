/**
 * Short-lived cache of the public clinic page (`GET /public/clinics/:slug`, D-46).
 *
 * Absorbs the QR rush when a clinic opens: everyone scanning the poster within 30 s shares one
 * set of DB queries. Per process and nothing depends on it (rule 9 in docs/ARCHITECTURE.md): a restart only
 * costs a few cache misses. Entries are keyed by the slug as requested and remember their clinic,
 * so a queue change can drop every entry of that clinic (`forgetClinic`). Unknown slugs throw
 * before anything is stored, so the cache holds at most the clinics actually in use.
 */
export class ClinicPageCache<T> {
  private readonly entries = new Map<string, { clinicId: string; value: T; expiresAt: number }>();

  constructor(
    private readonly ttlMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  get size(): number {
    return this.entries.size;
  }

  get(slug: string): T | undefined {
    const entry = this.entries.get(slug);
    if (!entry) return undefined;
    if (entry.expiresAt <= this.now()) {
      this.entries.delete(slug);
      return undefined;
    }
    return entry.value;
  }

  set(slug: string, clinicId: string, value: T): void {
    if (this.ttlMs <= 0) return;
    const now = this.now();
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt <= now) this.entries.delete(key);
    }
    this.entries.set(slug, { clinicId, value, expiresAt: now + this.ttlMs });
  }

  forgetClinic(clinicId: string): void {
    for (const [key, entry] of this.entries) {
      if (entry.clinicId === clinicId) this.entries.delete(key);
    }
  }

  clear(): void {
    this.entries.clear();
  }
}
