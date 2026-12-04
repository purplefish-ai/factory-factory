/**
 * The index `step` items away from `current` in a list of `count` items, for
 * next/previous keyboard navigation. Returns -1 for an empty list.
 *
 * - A negative `current` means nothing is selected: a forward step lands on the
 *   first item and a backward step on the last.
 * - A `current` past the end belongs to a list that shrank, so it counts as the
 *   last item.
 * - `wrap` cycles past either end; otherwise the result stops at the ends.
 */
export function stepIndex(
  current: number,
  count: number,
  step: number,
  { wrap }: { wrap: boolean }
): number {
  if (count <= 0) {
    return -1;
  }
  const last = count - 1;
  if (current < 0) {
    return step < 0 ? last : 0;
  }
  const next = Math.min(current, last) + step;
  if (wrap) {
    return ((next % count) + count) % count;
  }
  return Math.max(0, Math.min(next, last));
}
