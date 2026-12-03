/**
 * Forms validate with the same Zod schemas the server uses (CLAUDE.md rule 8). These helpers turn
 * a failed `safeParse` into one message per field without depending on zod directly.
 */
interface Issue {
  path: PropertyKey[];
  message: string;
}

export type FieldErrors = Partial<Record<string, string>>;

/** First message per top-level field. */
export function fieldErrors(error: { issues: readonly Issue[] }): FieldErrors {
  const out: FieldErrors = {};
  for (const issue of error.issues) {
    const key = String(issue.path[0] ?? '_');
    out[key] ??= issue.message;
  }
  return out;
}
