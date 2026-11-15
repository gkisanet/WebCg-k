/** Keep a screen-space anchor at the same GU when zoom changes. */
export function anchoredTimelineScroll(
  scrollLeft: number,
  oldZoom: number,
  newZoom: number,
  offset: number,
  gutter: number,
) {
  return Math.max(
    0,
    ((scrollLeft + Math.max(gutter, offset) - gutter) * newZoom) / oldZoom -
      Math.max(gutter, offset) +
      gutter,
  );
}
export function clampTimelineZoom(value: number) {
  return Math.max(0.02, Math.min(3, value));
}
