/** Clinic slugs: the public link is `${WEB_URL}/c/${slug}` (D-35). */
export const SLUG_MAX = 50;
export const SLUG_MIN = 3;
export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Fallback when a name has no latin letters or digits (e.g. a Telugu-only name). */
const FALLBACK = 'clinic';

/**
 * "Sri Sai Clinic & Diagnostics" → "sri-sai-clinic-diagnostics". Accents are folded
 * ("Clínica" → "clinica"); anything else that isn't a-z / 0-9 becomes a single hyphen.
 */
export function slugify(name: string, max = SLUG_MAX): string {
  const slug = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/, '');
  return slug.length >= SLUG_MIN ? slug : slug ? `${slug}-${FALLBACK}`.slice(0, max) : FALLBACK;
}

/** `base` with `-n` appended (n ≥ 2), shortened so the result still fits SLUG_MAX. */
export function slugWithSuffix(base: string, n: number): string {
  if (n < 2) return base;
  const suffix = `-${n}`;
  return `${base.slice(0, SLUG_MAX - suffix.length).replace(/-+$/, '')}${suffix}`;
}
