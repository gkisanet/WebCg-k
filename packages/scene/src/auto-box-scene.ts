import type {
  SceneDocument,
  SceneElement,
  TextElement,
  TextStyle,
} from "@webcg/contracts";
import { layoutAutoBox } from "./auto-box";
import { localMatrix, multiply } from "./geometry";
import { LayoutError } from "./layout";
import { layoutStaticRichText } from "./static-rich-text";
import { layoutStaticText, type TextMetrics } from "./static-text";

/** Returns an independent render tree; the request key and saved source keep authored geometry. */
export function resolveSceneAutoBoxes(
  document: SceneDocument,
  values: ReadonlyMap<string, string>,
  measure: (
    node: TextElement,
    text: string,
    size: number,
    spacing: number,
    style?: TextStyle,
  ) => TextMetrics,
): SceneDocument {
  const visit = (nodes: SceneElement[]): SceneElement[] =>
    nodes.map((node) => {
      if (node.type !== "group") return node;
      if (!node.autoBox) return { ...node, children: visit(node.children) };
      const rule = node.autoBox;
      const text = node.children.find((n) => n.id === rule.textId);
      const background = node.children.find((n) => n.id === rule.backgroundId);
      if (text?.type !== "text" || background?.type !== "rect")
        throw Error("자동 상자 요소를 확인하세요.");
      const value = values.get(text.id);
      if (value === undefined) throw Error("자동 상자의 문구가 없습니다.");
      const appearance = text.appearance?.text;
      const source = {
        text: value,
        fontSize: text.fontSize,
        bold: false,
        align: text.align,
        letterSpacing:
          appearance?.metrics === "node" || !appearance
            ? (text.letterSpacing / text.fontSize) * 100
            : appearance.trackingPercent,
        lineHeight:
          appearance?.metrics === "node" || !appearance
            ? (text.lineHeight / text.fontSize) * 100
            : appearance.leadingPercent,
      };
      const result = layoutAutoBox(rule, node, (area) =>
        text.textFormatting?.runs.length
          ? layoutStaticRichText(
              { ...source, ...area, textFormatting: text.textFormatting },
              (value, size, spacing, style) =>
                measure(text, value, size, spacing, style),
            )
          : layoutStaticText(
              { ...source, ...area },
              (value, size, _bold, spacing = 0) =>
                measure(text, value, size, spacing),
            ),
      );
      if (result.overflow)
        throw new LayoutError([
          {
            code: "layout_overflow",
            nodeId: node.id,
            path: ["autoBox"],
            required: null,
            available: rule.maxWidth,
            unit: "width",
            message: "자동 상자의 문구가 허용 크기·줄 수를 넘었습니다.",
          },
        ]);
      const matrix = multiply(localMatrix(node), [
        1,
        0,
        0,
        1,
        result.offset.x,
        result.offset.y,
      ]);
      return {
        ...node,
        x: 0,
        y: 0,
        rotationDeg: 0,
        origin: { x: 0, y: 0 },
        affineTransform: matrix,
        width: result.width,
        height: result.height,
        children: [
          {
            ...background,
            x: 0,
            y: 0,
            width: result.width,
            height: result.height,
          },
          {
            ...text,
            x: result.text.x,
            y: result.text.y,
            width: result.text.width,
            height: result.text.height,
            appearance: {
              ...text.appearance,
              text: {
                mode: rule.textFit,
                minimum: rule.minFontSize,
                maxLines: rule.maxLines,
                trackingPercent: source.letterSpacing,
                leadingPercent: source.lineHeight,
              },
            },
          },
        ],
      };
    });
  return { ...document, elements: visit(document.elements) };
}
