/**
 * Forms validate with the same Zod schemas the server uses (rule 8 in docs/ARCHITECTURE.md). These helpers turn
 * a failed `safeParse` into one message per field without depending on zod directly.
 */
interface Issue {
  path: PropertyKey[];
  message: string;
}

export type FieldErrors = Partial<Record<string, string>>;

/** First message per field, keyed by its dotted path (`email`, `owner.email`). */
export function fieldErrors(error: { issues: readonly Issue[] }): FieldErrors {
  const out: FieldErrors = {};
  for (const issue of error.issues) {
    const key = issue.path.length ? issue.path.map(String).join('.') : '_';
    out[key] ??= issue.message;
  }
  return out;
}
