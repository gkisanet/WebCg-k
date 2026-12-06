import { tr, useLocale } from "../../i18n";

export type HtmlPreviewBackground = "tennis" | "debate";

/** Host-only reference viewfinders. Never included in graphic output or sandbox DOM. */
export function HtmlPreviewBackdrop({ kind }: { kind: HtmlPreviewBackground }) {
  useLocale();
  return (
    <svg
      className="hg-preview-backdrop"
      viewBox="0 0 1920 1080"
      aria-hidden="true"
      style={{
        position: "absolute",
        inset: 0,
        width: "100%",
        height: "100%",
        pointerEvents: "none",
      }}
    >
      <defs>
        <linearGradient id={`studio-${kind}`} x1="0" y1="0" x2="1" y2="1">
          <stop stopColor={kind === "tennis" ? "#162e26" : "#111826"} />
          <stop
            offset="1"
            stopColor={kind === "tennis" ? "#0b1814" : "#080c14"}
          />
        </linearGradient>
        <pattern
          id={`grid-${kind}`}
          width="120"
          height="120"
          patternUnits="userSpaceOnUse"
        >
          <path
            d="M 120 0 L 0 0 0 120"
            fill="none"
            stroke="rgba(148, 163, 184, 0.08)"
            strokeWidth="1"
          />
        </pattern>
      </defs>
      <rect width="1920" height="1080" fill={`url(#studio-${kind})`} />
      <rect width="1920" height="1080" fill={`url(#grid-${kind})`} />

      {/* Broadcast 93% Action-Safe & 90% Title-Safe Calibration Guides */}
      <rect
        x="67"
        y="38"
        width="1786"
        height="1004"
        fill="none"
        stroke="rgba(148, 163, 184, 0.18)"
        strokeWidth="1"
        strokeDasharray="8 6"
      />
      <rect
        x="96"
        y="54"
        width="1728"
        height="972"
        fill="none"
        stroke="rgba(226, 232, 240, 0.22)"
        strokeWidth="1.5"
      />

      {/* Optical center crosshairs */}
      <path
        d="M940 540H980M960 520V560"
        stroke="rgba(226, 232, 240, 0.25)"
        strokeWidth="1.5"
      />

      {kind === "tennis" ? (
        <g opacity="0.52">
          <path
            d="M420 210H1500L1780 990H140Z"
            fill="rgba(46, 114, 82, 0.45)"
            stroke="rgba(226, 232, 240, 0.45)"
            strokeWidth="2.5"
          />
          <path
            d="M500 210 310 990M1420 210 1610 990M310 600H1610M375 418H1545M215 805H1705M960 418V805"
            fill="none"
            stroke="rgba(226, 232, 240, 0.35)"
            strokeWidth="2"
          />
        </g>
      ) : (
        <g>
          {/* Two-camera subject framing reticles (non-cartoon broadcast guides) */}
          <rect
            x="160"
            y="140"
            width="680"
            height="640"
            fill="rgba(30, 41, 59, 0.38)"
            stroke="rgba(148, 163, 184, 0.28)"
            strokeWidth="1.5"
          />
          <rect
            x="1080"
            y="140"
            width="680"
            height="640"
            fill="rgba(30, 41, 59, 0.38)"
            stroke="rgba(148, 163, 184, 0.28)"
            strokeWidth="1.5"
          />
          <path
            d="M500 280V340M470 310H530M1420 280V340M1390 310H1450"
            stroke="rgba(203, 213, 225, 0.35)"
            strokeWidth="1.5"
          />
          <text
            x="184"
            y="176"
            fill="rgba(203, 213, 225, 0.52)"
            fontSize="14"
            letterSpacing="3"
          >
            CAM 1 · HOST ZONE
          </text>
          <text
            x="1104"
            y="176"
            fill="rgba(203, 213, 225, 0.52)"
            fontSize="14"
            letterSpacing="3"
          >
            CAM 2 · GUEST ZONE
          </text>
        </g>
      )}

      <text
        x="96"
        y="84"
        fill="#cbd5e1"
        fontSize="16"
        letterSpacing="3.5"
        opacity=".68"
      >
        {kind === "tennis"
          ? "TENNIS / PROGRAM REFERENCE · 90% TITLE SAFE"
          : "STUDIO / CAMERA REFERENCE · 90% TITLE SAFE"}
      </text>
      <text
        x="1824"
        y="1012"
        textAnchor="end"
        fill="#cbd5e1"
        fontSize="14"
        letterSpacing="2"
        opacity=".6"
      >
        {tr("예시 배경 · 그래픽 출력에 포함되지 않습니다")}
      </text>
    </svg>
  );
}
