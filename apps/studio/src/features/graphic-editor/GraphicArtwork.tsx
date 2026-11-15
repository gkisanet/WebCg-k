import { rightFadeStops } from "@webcg/contracts";
import { createContext, useContext, useId } from "react";
import "./graphic-artwork.css";
import { GraphicGroupArtwork } from "./GraphicGroupArtwork";
import { GraphicImageArtwork } from "./GraphicImageArtwork";
import { GraphicRichText } from "./GraphicRichText";
import { compoundPath } from "./graphic-boolean";
import type { GraphicDocument } from "./graphic-document";
import { shadowBounds } from "./graphic-effects";
import type { MotionFrame, MotionPose } from "./graphic-motion";
import { sortedStops } from "./graphic-paint";
import { isRichTextLayout, legacyGraphicText } from "./graphic-text";
import { useGraphicAutoBoxes, useGraphicText } from "./graphic-text-browser";
import {
  graphicFontFamily,
  graphicFontStyle,
  graphicFontWeight,
  graphicTracking,
} from "./graphic-typography";

export const GraphicArtworkExample = createContext(true);

/** Shared projection; motion is transient and never alters the source document. */
export function GraphicArtwork({
  document: source,
  title = "방송 그래픽",
  className = "",
  motion,
  motionBackground,
}: {
  document: GraphicDocument;
  title?: string;
  className?: string;
  motion?: MotionFrame;
  motionBackground?: MotionPose;
}) {
  const doc = useGraphicAutoBoxes(source);
  const uid = useId().replaceAll(":", "");
  const example = useContext(GraphicArtworkExample);
  const text = useGraphicText(doc);
  return (
    <svg
      className={`graphic-artwork ${className}`}
      data-fonts-ready={text.ready}
      viewBox={`0 0 ${doc.width} ${doc.height}`}
      preserveAspectRatio="xMidYMid meet"
      textRendering="geometricPrecision"
      role="img"
      aria-label={`${title} ${example ? "예시 " : ""}미리보기`}
    >
      {doc.background && (
        <rect
          width={doc.width}
          height={doc.height}
          fill={doc.background}
          opacity={
            motionBackground
              ? motionBackground.visible
                ? motionBackground.opacity
                : 0
              : 1
          }
          transform={
            motionBackground
              ? `translate(${motionBackground.x + doc.width / 2} ${motionBackground.y + doc.height / 2}) rotate(${motionBackground.rotation}) scale(${motionBackground.scale}) translate(${-doc.width / 2} ${-doc.height / 2})`
              : undefined
          }
        />
      )}
      <GraphicGroupArtwork document={doc}>
        {doc.elements
          .filter((node) => !node.hidden)
          .map((node, index) => {
            const clip = `${uid}-${index}`;
            const paintId = `${clip}-paint`;
            const gradient = node.type !== "image" ? node.fill : null;
            const fill = gradient ? `url(#${paintId})` : node.color;
            const stroke =
              node.type !== "image" && node.stroke?.enabled
                ? node.stroke
                : null;
            const shadow = node.shadow?.enabled ? node.shadow : null;
            const shadowId = `${clip}-shadow`;
            const strokeWidth = stroke?.width ?? 0;
            const outline = {
              stroke: stroke?.color,
              strokeWidth,
              strokeOpacity: (stroke?.opacity ?? 100) / 100,
              strokeLinejoin: "round" as const,
            };
            const layout = text.layouts.get(node.id);
            const pose = motion?.[node.id];
            return (
              <g
                key={node.id}
                data-element-id={node.id}
                opacity={
                  (node.opacity / 100) *
                  (pose ? (pose.visible ? pose.opacity : 0) : 1)
                }
                transform={
                  (node.parentTransform
                    ? `matrix(${node.parentTransform.join(" ")}) `
                    : "") +
                  (pose
                    ? `translate(${node.x + pose.x} ${node.y + pose.y}) translate(${node.width / 2} ${node.height / 2}) rotate(${node.rotation + pose.rotation}) scale(${pose.scale}) translate(${-node.width / 2} ${-node.height / 2})`
                    : `translate(${node.x} ${node.y}) rotate(${node.rotation} ${node.width / 2} ${node.height / 2})`)
                }
              >
                <defs>
                  {shadow && (
                    <filter
                      id={shadowId}
                      filterUnits="userSpaceOnUse"
                      primitiveUnits="userSpaceOnUse"
                      {...shadowBounds(
                        node.width,
                        node.height,
                        strokeWidth,
                        shadow,
                      )}
                      colorInterpolationFilters="sRGB"
                    >
                      <feDropShadow
                        dx={shadow.x}
                        dy={shadow.y}
                        stdDeviation={shadow.blur / 2}
                        floodColor={shadow.color}
                        floodOpacity={shadow.opacity / 100}
                      />
                    </filter>
                  )}
                  {gradient &&
                    (gradient.type === "linear" ? (
                      <linearGradient
                        id={paintId}
                        gradientUnits="userSpaceOnUse"
                        gradientTransform={`scale(${node.width} ${node.height})`}
                        x1={gradient.start.x}
                        y1={gradient.start.y}
                        x2={gradient.end.x}
                        y2={gradient.end.y}
                      >
                        {rightFadeStops(
                          gradient.stops,
                          node.width,
                          gradient.edgeFade,
                          100,
                        ).map((stop) => (
                          <stop
                            key={stop.id}
                            offset={`${stop.offset}%`}
                            stopColor={stop.color}
                            stopOpacity={stop.opacity / 100}
                          />
                        ))}
                      </linearGradient>
                    ) : (
                      <radialGradient
                        id={paintId}
                        gradientUnits="userSpaceOnUse"
                        gradientTransform={`scale(${node.width} ${node.height})`}
                        cx={gradient.start.x}
                        cy={gradient.start.y}
                        r={Math.hypot(
                          gradient.end.x - gradient.start.x,
                          gradient.end.y - gradient.start.y,
                        )}
                      >
                        {sortedStops(gradient).map((stop) => (
                          <stop
                            key={stop.id}
                            offset={`${stop.offset}%`}
                            stopColor={stop.color}
                            stopOpacity={stop.opacity / 100}
                          />
                        ))}
                      </radialGradient>
                    ))}
                  <clipPath id={clip}>
                    <rect
                      x={node.type === "text" ? -strokeWidth / 2 : 0}
                      y={node.type === "text" ? -strokeWidth / 2 : 0}
                      width={
                        node.width + (node.type === "text" ? strokeWidth : 0)
                      }
                      height={
                        node.height + (node.type === "text" ? strokeWidth : 0)
                      }
                      rx={node.radius}
                    />
                  </clipPath>
                </defs>
                <g
                  filter={shadow ? `url(#${shadowId})` : undefined}
                  data-graphic-effects=""
                >
                  {node.compound ? (
                    <path
                      {...outline}
                      d={compoundPath(node)}
                      fill={fill}
                      fillRule="evenodd"
                      data-compound-operation={node.compound.operation}
                    />
                  ) : node.type === "rect" ? (
                    <rect
                      {...outline}
                      width={node.width}
                      height={node.height}
                      rx={node.radius}
                      fill={fill}
                    />
                  ) : node.type === "image" ? (
                    <GraphicImageArtwork node={node} clip={clip} />
                  ) : layout && isRichTextLayout(layout) ? (
                    <GraphicRichText
                      node={node}
                      layout={layout}
                      fill={fill}
                      clip={clip}
                      stroke={outline}
                    />
                  ) : (
                    <g clipPath={`url(#${clip})`}>
                      <text
                        transform={
                          layout?.scaleX
                            ? `scale(${layout.scaleX} 1)`
                            : undefined
                        }
                        {...outline}
                        fill={fill}
                        data-text-id={node.id}
                        data-text-overflow={text.ready && !!layout?.overflow}
                        data-text-fit={node.textFit ?? "none"}
                        fontFamily={graphicFontFamily(node)}
                        fontStyle={graphicFontStyle(node)}
                        fontSize={layout?.fontSize ?? node.fontSize}
                        fontWeight={graphicFontWeight(node)}
                        style={{ fontKerning: "normal", fontSynthesis: "none" }}
                        letterSpacing={
                          ((layout?.fontSize ?? node.fontSize) *
                            graphicTracking(node)) /
                          100
                        }
                        dominantBaseline={
                          legacyGraphicText(node) ? "central" : undefined
                        }
                        xmlSpace="preserve"
                        textAnchor={
                          node.align === "center"
                            ? "middle"
                            : node.align === "right"
                              ? "end"
                              : "start"
                        }
                      >
                        {layout?.lines.map((line, lineIndex) => (
                          <tspan
                            // Lines are stateless SVG text runs; repeated empty lines need positional keys.
                            // biome-ignore lint/suspicious/noArrayIndexKey: text line positions have no independent identity.
                            key={`${lineIndex}-${line.text}`}
                            x={line.x / (layout.scaleX ?? 1)}
                            y={line.y}
                          >
                            {line.text || "\u00a0"}
                          </tspan>
                        ))}
                      </text>
                    </g>
                  )}
                </g>
              </g>
            );
          })}
      </GraphicGroupArtwork>
    </svg>
  );
}
