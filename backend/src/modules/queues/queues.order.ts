import type { Token } from '@prisma/client';

type CallOrderFields = Pick<Token, 'isPriority' | 'recalledAt' | 'tokenNo'>;

/**
 * Call order (D-02, D-08): priority first, then recalled tokens (earliest recall first),
 * then token number. Same order as `CALL_ORDER` below, which the database uses.
 */
export function compareCallOrder(a: CallOrderFields, b: CallOrderFields) {
  if (a.isPriority !== b.isPriority) return a.isPriority ? -1 : 1;
  const ra = a.recalledAt?.getTime() ?? Infinity;
  const rb = b.recalledAt?.getTime() ?? Infinity;
  if (ra !== rb) return ra - rb;
  return a.tokenNo - b.tokenNo;
}

/** Prisma `orderBy` for "who is called next". Keep in step with `compareCallOrder`. */
export const CALL_ORDER = [
  { isPriority: 'desc' as const },
  { recalledAt: { sort: 'asc' as const, nulls: 'last' as const } },
  { tokenNo: 'asc' as const },
];
