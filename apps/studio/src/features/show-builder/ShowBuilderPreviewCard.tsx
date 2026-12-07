import type { AdaptiveSlotLayout, ShowThemeTokens } from "@webcg/contracts";
import type { CSSProperties } from "react";

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace("#", "");
  const r = parseInt(clean.slice(0, 2), 16) || 0;
  const g = parseInt(clean.slice(2, 4), 16) || 0;
  const b = parseInt(clean.slice(4, 6), 16) || 0;
  return `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(2)})`;
}

/**
 * Pure React broadcast preview renderer for a single Role Archetype.
 * Directly consumes `AdaptiveSlotLayout` + `ShowThemeTokens` without innerHTML,
 * scaling 1920x1080 broadcast typography proportionally via `cqw` so the preview
 * matches the compiled 1920x1080 Native/HTML broadcast output pixel-for-pixel.
 */
export function ShowBuilderPreviewCard({
  layout,
  theme,
  values,
}: {
  layout: AdaptiveSlotLayout;
  theme: ShowThemeTokens;
  values: {
    badge: string;
    headline: string;
    body: string;
    source: string;
  };
}) {
  // 1920px 캔버스 기준 px 크기를 16:9 컨테이너 너비(100cqw = 1920px)로 비례 변환합니다.
  const cqw = (px1920: number) => `${((px1920 / 1920) * 100).toFixed(3)}cqw`;

  const background =
    theme.effect === "gradient"
      ? `linear-gradient(${theme.gradientAngle}deg, ${hexToRgba(theme.surfaceBg, theme.surfaceOpacity)} 0%, ${hexToRgba(theme.surfaceBgAlt, theme.surfaceOpacity)} 100%)`
      : hexToRgba(theme.surfaceBg, theme.surfaceOpacity);

  const isHorizontal = layout.flow === "horizontal";

  const plateStyle: CSSProperties = {
    width: "100%",
    height: "100%",
    background,
    backdropFilter:
      theme.effect === "glass-blur" ? `blur(${theme.blurPx}px)` : undefined,
    WebkitBackdropFilter:
      theme.effect === "glass-blur" ? `blur(${theme.blurPx}px)` : undefined,
    border: `1px solid ${theme.borderColor}`,
    borderRadius: cqw(theme.radiusPx),
    overflow: "hidden",
    boxShadow: "0 12px 30px rgba(0, 0, 0, 0.36)",
    color: theme.inkPrimary,
    fontVariantNumeric: "tabular-nums",
    display: isHorizontal ? "grid" : "flex",
    gridTemplateColumns: isHorizontal
      ? `${cqw(layout.railSize)} minmax(${cqw(120)}, auto) minmax(0, 1fr)`
      : undefined,
    flexDirection: isHorizontal ? undefined : "column",
    alignItems: isHorizontal ? "stretch" : undefined,
    boxSizing: "border-box",
  };

  if (isHorizontal) {
    return (
      <div style={plateStyle} data-flow="horizontal">
        <span style={{ background: theme.accent, display: "block" }} />
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: `0 ${cqw(18)}`,
            background: theme.accent,
            color: theme.accentInk,
          }}
        >
          <span
            style={{
              fontSize: cqw(layout.typography.badgeSize),
              fontWeight: 800,
              letterSpacing: "0.07em",
              whiteSpace: "nowrap",
            }}
          >
            {values.badge}
          </span>
        </div>
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            justifyContent: "center",
            gap: cqw(4),
            padding: `${cqw(layout.paddingY)} ${cqw(layout.paddingX)}`,
            minWidth: 0,
            overflow: "hidden",
          }}
        >
          <div
            style={{
              fontSize: cqw(layout.typography.titleSize),
              fontWeight: 800,
              lineHeight: 1.18,
              letterSpacing: "-0.02em",
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
          >
            {values.headline}
          </div>
          {layout.showBody && values.body.trim() && (
            <div
              style={{
                fontSize: cqw(layout.typography.bodySize),
                lineHeight: 1.32,
                color: theme.inkSecondary,
                display: "-webkit-box",
                WebkitLineClamp: Math.max(1, layout.typography.maxBodyLines),
                WebkitBoxOrient: "vertical",
                overflow: "hidden",
              }}
            >
              {values.body}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div style={plateStyle} data-flow="vertical">
      <span
        style={{
          height: cqw(layout.railSize),
          background: `linear-gradient(90deg, ${theme.accent} 0%, ${theme.accentSecondary} 100%)`,
          flexShrink: 0,
          display: "block",
        }}
      />
      <div
        style={{
          display: "flex",
          alignItems: "center",
          padding: `${cqw(10)} ${cqw(layout.paddingX)}`,
          background: hexToRgba(
            theme.surfaceBgAlt,
            theme.effect === "glass-blur" ? 0.65 : 0.96,
          ),
          borderBottom: `1px solid ${theme.borderColor}`,
          flexShrink: 0,
        }}
      >
        <span
          style={{
            fontSize: cqw(layout.typography.badgeSize),
            fontWeight: 800,
            letterSpacing: "0.08em",
            color: theme.accent,
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          {values.badge}
        </span>
      </div>
      <div
        style={{
          flex: 1,
          display: "flex",
          flexDirection: "column",
          gap: cqw(layout.gap),
          padding: `${cqw(layout.paddingY)} ${cqw(layout.paddingX)}`,
          minHeight: 0,
          overflow: "hidden",
        }}
      >
        <div
          style={{
            fontSize: cqw(layout.typography.titleSize),
            fontWeight: 800,
            lineHeight: 1.2,
            letterSpacing: "-0.02em",
            wordBreak: "keep-all",
            display: "-webkit-box",
            WebkitLineClamp: Math.max(1, layout.typography.maxTitleLines),
            WebkitBoxOrient: "vertical",
            overflow: "hidden",
            flexShrink: 0,
          }}
        >
          {values.headline}
        </div>
        {layout.showDivider && (
          <span
            style={{
              display: "block",
              height: "2px",
              width: "100%",
              background: theme.borderColor,
              flexShrink: 0,
            }}
          />
        )}
        {layout.showBody && values.body.trim() && (
          <div
            style={{
              fontSize: cqw(layout.typography.bodySize),
              lineHeight: 1.44,
              color: theme.inkSecondary,
              wordBreak: "keep-all",
              display: "-webkit-box",
              WebkitLineClamp: Math.max(1, layout.typography.maxBodyLines || 3),
              WebkitBoxOrient: "vertical",
              overflow: "hidden",
            }}
          >
            {values.body}
          </div>
        )}
      </div>
      {layout.showSource && values.source.trim() && (
        <div
          style={{
            padding: `${cqw(9)} ${cqw(layout.paddingX)}`,
            background: theme.accent,
            color: theme.accentInk,
            flexShrink: 0,
          }}
        >
          <span
            style={{
              fontSize: cqw(layout.typography.sourceSize),
              fontWeight: 800,
              letterSpacing: "0.05em",
            }}
          >
            {values.source}
          </span>
        </div>
      )}
    </div>
  );
}
