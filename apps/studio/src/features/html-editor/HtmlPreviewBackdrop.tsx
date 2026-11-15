import { tr, useLocale } from "../../i18n";

export type HtmlPreviewBackground = "tennis" | "debate";

/** Host-only reference pictures. Never included in the graphic document or
 * sandbox output, so the overlay remains transparent when exported. */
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
          <stop stopColor={kind === "tennis" ? "#39765b" : "#2d466b"} />
          <stop
            offset="1"
            stopColor={kind === "tennis" ? "#152d24" : "#111c30"}
          />
        </linearGradient>
        <linearGradient id="camera-left" x1="0" x2="1">
          <stop stopColor="#426384" />
          <stop offset="1" stopColor="#263b59" />
        </linearGradient>
        <linearGradient id="camera-right" x1="0" x2="1">
          <stop stopColor="#4d3b52" />
          <stop offset="1" stopColor="#283a53" />
        </linearGradient>
      </defs>
      <rect width="1920" height="1080" fill={`url(#studio-${kind})`} />
      {kind === "tennis" ? (
        <>
          <path
            d="M430 190H1490L1810 1050H110Z"
            fill="#4e9973"
            stroke="#a3c6a5"
            strokeWidth="4"
          />
          <path
            d="M505 190 300 1050M1415 190 1620 1050M300 620H1620M365 425H1555M200 845H1720M960 425V845"
            fill="none"
            stroke="#e0e9d4"
            strokeWidth="4"
            opacity=".7"
          />
          <path d="M220 620H1700" stroke="#17332c" strokeWidth="14" />
          <path d="M220 615H1700" stroke="#cbd6ca" strokeWidth="3" />
          <g fill="#e2e9db">
            <circle cx="980" cy="304" r="18" />
            <path d="M962 325H998L1010 385H950Z" />
            <circle cx="1160" cy="810" r="25" />
            <path d="M1134 842H1188L1212 925H1107Z" />
          </g>
          <circle cx="1090" cy="531" r="6" fill="#e8f88f" />
        </>
      ) : (
        <>
          <rect
            x="64"
            y="100"
            width="880"
            height="760"
            fill="url(#camera-left)"
          />
          <rect
            x="976"
            y="100"
            width="880"
            height="760"
            fill="url(#camera-right)"
          />
          {[500, 1420].map((x, index) => (
            <g key={x}>
              <ellipse
                cx={x}
                cy="829"
                rx="270"
                ry="42"
                fill="#07121f"
                opacity=".3"
              />
              <path
                d={`M${x - 220} 830V660Q${x - 220} 520 ${x} 520Q${x + 220} 520 ${x + 220} 660V830Z`}
                fill={index === 0 ? "#172b43" : "#262a3b"}
              />
              <path
                d={`M${x - 76} 525 ${x} 695 ${x + 76} 525Z`}
                fill="#d8dce0"
              />
              <path
                d={`M${x - 18} 580 ${x} 566 ${x + 18} 580 ${x + 12} 720 ${x - 12} 720Z`}
                fill={index === 0 ? "#6a95ba" : "#ad7d85"}
              />
              <rect
                x={x - 37}
                y="440"
                width="74"
                height="100"
                rx="25"
                fill="#bba48c"
              />
              <ellipse cx={x} cy="350" rx="103" ry="135" fill="#cdb8a1" />
              <path
                d={`M${x - 104} 345Q${x - 130} 179 ${x} 193Q${x + 125} 182 ${x + 106} 345L${x + 75} 285Q${x - 10} 318 ${x - 75} 268Z`}
                fill={index === 0 ? "#263442" : "#3c3030"}
              />
              <path
                d={`M${x - 47} 352H${x - 22}M${x + 22} 352H${x + 47}M${x - 28} 417Q${x} 428 ${x + 28} 417`}
                fill="none"
                stroke="#8e7968"
                strokeWidth="5"
                strokeLinecap="round"
              />
            </g>
          ))}
          <path
            d="M960 100V860"
            stroke="#adbdce"
            strokeWidth="2"
            opacity=".35"
          />
        </>
      )}
      <text
        x="96"
        y="69"
        fill="#dae3dc"
        fontSize="18"
        letterSpacing="4"
        opacity=".7"
      >
        {kind === "tennis"
          ? "TENNIS / PROGRAM REFERENCE"
          : "STUDIO / CAMERA REFERENCE"}
      </text>
      <text
        x="1824"
        y="1030"
        textAnchor="end"
        fill="#c5d1df"
        fontSize="14"
        letterSpacing="2"
        opacity=".6"
      >
        {tr("예시 배경 · 그래픽 출력에 포함되지 않습니다")}
      </text>
    </svg>
  );
}
