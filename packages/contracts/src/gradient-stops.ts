/** Keep the fade length in authored pixels as a box grows. Offsets use the caller's units. */
export function rightFadeStops<
  T extends { offset: number; opacity: number; id?: string },
>(
  stops: readonly T[],
  width: number,
  length: number | undefined,
  max = 1,
): T[] {
  const sorted = [...stops].sort((a, b) => a.offset - b.offset);
  if (length === undefined || !sorted.length) return sorted;
  const solid = sorted[0] as T,
    end = sorted.at(-1) as T;
  return [
    { ...solid, offset: 0 },
    {
      ...solid,
      ...(solid.id ? { id: `${solid.id}-edge` } : {}),
      offset: Math.max(0, 1 - length / Math.max(1, width)) * max,
    },
    { ...end, offset: max, opacity: 0 },
  ];
}
