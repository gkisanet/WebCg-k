import {
  staticEditorFaceWeights,
  staticEditorFontFamilySchema,
  staticEditorFontStyle,
} from "@webcg/contracts";
import {
  cssFamily,
  fontFamilies,
  managedFontFamily,
} from "../assets/font-library-data";
import type { GraphicElement } from "./graphic-document";

export const typographyProperties = [
  "fontFamily",
  "fontWeight",
  "letterSpacing",
  "lineHeight",
] as const;
export type TypographyProperty = (typeof typographyProperties)[number];
export function graphicFont(node: Pick<GraphicElement, "fontFamily">) {
  const font =
    managedFontFamily(node.fontFamily ?? "") ??
    fontFamilies.find((font) => font.id === node.fontFamily) ??
    (node.fontFamily?.startsWith("asset-font-")
      ? {
          id: node.fontFamily,
          name: "등록 서체",
          category: "사용자",
          file: node.fontFamily,
          weights: [...staticEditorFaceWeights(node.fontFamily)],
          source: "",
        }
      : fontFamilies[0]);
  if (!font) throw new Error("등록된 서체가 없습니다.");
  return font;
}
export const graphicFontFamily = (node: Pick<GraphicElement, "fontFamily">) =>
  `${cssFamily(graphicFont(node))}, sans-serif`;
/** Keep a preferred weight across font changes, but render only a face the family actually provides. */
export function graphicFontWeight(
  node: Pick<GraphicElement, "fontFamily" | "fontWeight" | "bold">,
) {
  const preferred = node.fontWeight ?? (node.bold ? 700 : 400);
  return graphicFont(node).weights.reduce((best, weight) =>
    Math.abs(weight - preferred) < Math.abs(best - preferred) ? weight : best,
  );
}
export const graphicTracking = (node: Pick<GraphicElement, "letterSpacing">) =>
  node.letterSpacing ?? 0;
export const graphicLeading = (node: Pick<GraphicElement, "lineHeight">) =>
  node.lineHeight ?? 125;
export function validTypography(key: TypographyProperty, value: unknown) {
  if (key === "fontFamily")
    return (
      typeof value === "string" &&
      staticEditorFontFamilySchema.safeParse(value).success
    );
  if (typeof value !== "number" || !Number.isFinite(value)) return false;
  if (key === "fontWeight")
    return Number.isInteger(value) && value >= 100 && value <= 900;
  return key === "letterSpacing"
    ? value >= -10 && value <= 100
    : value >= 50 && value <= 300;
}

export const graphicFontStyle = (node: Pick<GraphicElement, "fontFamily">) =>
  staticEditorFontStyle(node.fontFamily ?? "suit");
