import type { EditorTextFont } from "@webcg/contracts";
import type { RichTextLayout } from "@webcg/scene/static-rich-text";
import type { GraphicElement } from "./graphic-document";
import { legacyGraphicText } from "./graphic-text";
import {
  graphicFontFamily,
  graphicFontStyle,
  graphicFontWeight,
  graphicTracking,
} from "./graphic-typography";

export function GraphicRichText({
  node,
  layout,
  fill,
  clip,
  stroke,
}: {
  node: GraphicElement;
  layout: RichTextLayout<EditorTextFont>;
  fill: string;
  clip: string;
  stroke: {
    stroke?: string;
    strokeWidth?: number;
    strokeOpacity?: number;
    strokeLinejoin?: "round";
  };
}) {
  const legacy = legacyGraphicText(node);
  const leading = (node.fontSize * (node.lineHeight ?? 125)) / 100;
  const scaleX = layout.scaleX ?? 1;
  return (
    <g clipPath={`url(#${clip})`}>
      <g transform={scaleX !== 1 ? `scale(${scaleX} 1)` : undefined}>
        {layout.lines.flatMap((line) => {
          const left =
            node.align === "center"
              ? line.x / scaleX - line.width / 2
              : node.align === "right"
                ? line.x / scaleX - line.width
                : line.x / scaleX;
          return line.runs.map((run) =>
            run.style.highlight ? (
              <rect
                key={run.sourceStart}
                x={left + run.x}
                y={line.y - (legacy ? leading / 2 : run.ascent)}
                width={run.width}
                height={legacy ? leading : run.ascent + run.descent}
                fill={run.style.highlight}
              />
            ) : null,
          );
        })}
        <text
          {...stroke}
          data-text-id={node.id}
          data-text-overflow={String(layout.overflow)}
          data-text-fit={node.textFit ?? "none"}
          fontSize={layout.fontSize}
          letterSpacing={(layout.fontSize * graphicTracking(node)) / 100}
          dominantBaseline={legacy ? "central" : undefined}
          xmlSpace="preserve"
          style={{ fontKerning: "normal", fontSynthesis: "none" }}
          textAnchor="start"
        >
          {layout.lines.flatMap((line) => {
            const left =
              node.align === "center"
                ? line.x / scaleX - line.width / 2
                : node.align === "right"
                  ? line.x / scaleX - line.width
                  : line.x / scaleX;
            return line.runs.map((run) => {
              const face = run.style.font
                ? {
                    ...node,
                    fontFamily: run.style.font.family,
                    fontWeight: run.style.font.weight,
                  }
                : node;
              return (
                <tspan
                  key={run.sourceStart}
                  data-text-run=""
                  x={left + run.x}
                  y={line.y}
                  fontFamily={graphicFontFamily(face)}
                  fontStyle={graphicFontStyle(face)}
                  fontWeight={graphicFontWeight(face)}
                  fill={run.style.color ?? fill}
                >
                  {run.text}
                </tspan>
              );
            });
          })}
        </text>
        {layout.lines.flatMap((line) => {
          const left =
            node.align === "center"
              ? line.x / scaleX - line.width / 2
              : node.align === "right"
                ? line.x / scaleX - line.width
                : line.x / scaleX;
          return line.runs.map((run) =>
            run.style.underline ? (
              <rect
                key={run.sourceStart}
                x={left + run.x}
                y={
                  line.y +
                  (legacy
                    ? layout.fontSize * 0.38
                    : Math.max(1, run.descent * 0.4))
                }
                width={run.width}
                height={Math.max(1, layout.fontSize / 18)}
                fill={run.style.color ?? fill}
              />
            ) : null,
          );
        })}
      </g>
    </g>
  );
}
