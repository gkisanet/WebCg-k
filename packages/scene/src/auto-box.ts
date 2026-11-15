import type { AutoBox } from "@webcg/contracts";
import type { TextLayout } from "./static-text";

export type AutoBoxTextArea = {
  width: number;
  height: number;
  textFit: AutoBox["textFit"];
  minFontSize: number;
  maxLines: number;
};

/** One-way measurement: natural text → constrained area → final box. No authored mutation. */
export function layoutAutoBox<T extends TextLayout>(
  rule: AutoBox,
  reference: { width: number; height: number },
  layout: (area: AutoBoxTextArea) => T,
) {
  const p = rule.padding;
  const clamp = (n: number, min: number, max: number) =>
    Math.max(min, Math.min(max, n));
  const natural = layout({
    width: 1_000_000,
    height: 1_000_000,
    textFit: rule.textFit === "shrink" ? "shrink" : "none",
    minFontSize: rule.minFontSize,
    maxLines: rule.maxLines,
  });
  const width = clamp(
    rule.width === "fixed"
      ? reference.width
      : Math.max(1, natural.contentWidth ?? 0) + p.left + p.right,
    rule.minWidth,
    rule.maxWidth,
  );
  const heightLimit = clamp(
    rule.height === "fixed" ? reference.height : rule.maxHeight,
    rule.minHeight,
    rule.maxHeight,
  );
  const area = {
    width: Math.max(1, width - p.left - p.right),
    height: Math.max(1, heightLimit - p.top - p.bottom),
    textFit: rule.textFit,
    minFontSize: rule.minFontSize,
    maxLines: rule.maxLines,
  };
  const fitted = layout(area);
  const height =
    rule.height === "fixed"
      ? heightLimit
      : clamp(
          (fitted.contentHeight ?? fitted.fontSize) + p.top + p.bottom,
          rule.minHeight,
          rule.maxHeight,
        );
  const contentHeight = Math.max(1, height - p.top - p.bottom);
  const final = layout({ ...area, height: contentHeight });
  const extra = Math.max(
    0,
    contentHeight - (final.contentHeight ?? contentHeight),
  );
  const dy =
    rule.verticalAlign === "middle"
      ? extra / 2
      : rule.verticalAlign === "bottom"
        ? extra
        : 0;
  return {
    width,
    height,
    offset: {
      x: (reference.width - width) * rule.anchor.x,
      y: (reference.height - height) * rule.anchor.y,
    },
    text: {
      ...area,
      x: p.left,
      y: p.top + dy,
      height: Math.max(1, contentHeight - dy),
    },
    layout: final,
    overflow:
      final.overflow || width <= p.left + p.right || height <= p.top + p.bottom,
  };
}
