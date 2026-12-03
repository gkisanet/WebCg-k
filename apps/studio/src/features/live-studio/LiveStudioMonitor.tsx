import {
  LIVE_CAMERA_PRESETS,
  type LiveCameraPreset,
  type LiveOverlayZone,
  type LiveQueueItem,
  type LiveStyleTheme,
} from "@webcg/contracts";
import { Radio } from "lucide-react";
import { tr, useLocale } from "../../i18n";
import { LiveHtmlSandboxLayer } from "./LiveHtmlSandboxLayer";

export type LiveOverlayCard = Pick<
  LiveQueueItem,
  | "id"
  | "kind"
  | "zone"
  | "title"
  | "headline"
  | "subtext"
  | "author"
  | "badge"
  | "htmlGraphic"
  | "htmlStyle"
>;

function CameraBackdropSvg({ preset }: { preset: LiveCameraPreset }) {
  return (
    <svg
      className="ls-camera-svg"
      viewBox="0 0 1920 1080"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="ls-studio-bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#1b2638" />
          <stop offset="100%" stopColor="#0d131d" />
        </linearGradient>
        <radialGradient id="ls-key-light" cx="50%" cy="22%" r="65%">
          <stop offset="0%" stopColor="#35527a" stopOpacity="0.48" />
          <stop offset="100%" stopColor="#0d131d" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect width="1920" height="1080" fill="url(#ls-studio-bg)" />
      <rect width="1920" height="1080" fill="url(#ls-key-light)" />
      {preset === "solo-talk" && (
        <g opacity="0.88">
          <ellipse cx="900" cy="420" rx="110" ry="138" fill="#516886" />
          <path
            d="M650 960C650 740 760 610 900 610C1040 610 1150 740 1150 960Z"
            fill="#324662"
          />
          <rect
            x="160"
            y="890"
            width="1600"
            height="190"
            rx="16"
            fill="#192434"
            opacity="0.7"
          />
        </g>
      )}
      {preset === "two-shot" && (
        <g opacity="0.88">
          <rect
            x="70"
            y="110"
            width="850"
            height="740"
            rx="18"
            fill="#203047"
            opacity="0.5"
          />
          <rect
            x="1000"
            y="110"
            width="850"
            height="740"
            rx="18"
            fill="#282b44"
            opacity="0.5"
          />
          {[420, 1500].map((cx, idx) => (
            <g key={cx}>
              <ellipse
                cx={cx}
                cy="390"
                rx="96"
                ry="120"
                fill={idx === 0 ? "#556f91" : "#6c6486"}
              />
              <path
                d={`M${cx - 210} 850C${cx - 210} 660 ${cx - 120} 550 ${cx} 550C${cx + 120} 550 ${cx + 210} 660 ${cx + 210} 850Z`}
                fill={idx === 0 ? "#314866" : "#403a5a"}
              />
            </g>
          ))}
        </g>
      )}
      {preset === "slide-host" && (
        <g opacity="0.9">
          <rect
            x="72"
            y="110"
            width="1190"
            height="720"
            rx="18"
            fill="#141e2e"
            stroke="#314563"
            strokeWidth="3"
          />
          <rect x="128" y="186" width="520" height="28" rx="8" fill="#324a6e" />
          <rect x="128" y="246" width="820" height="18" rx="6" fill="#24354e" />
          <rect
            x="128"
            y="300"
            width="1078"
            height="460"
            rx="12"
            fill="#1b2940"
          />
          <rect
            x="1320"
            y="140"
            width="528"
            height="790"
            rx="18"
            fill="#23344d"
            opacity="0.72"
          />
          <ellipse cx="1584" cy="400" rx="88" ry="112" fill="#577092" />
          <path
            d="M1400 930C1400 720 1480 600 1584 600C1688 600 1768 720 1768 930Z"
            fill="#344a68"
          />
        </g>
      )}
    </svg>
  );
}

function zoneBoxStyle(
  preset: LiveCameraPreset,
  zone: LiveOverlayZone,
): React.CSSProperties {
  const spec = LIVE_CAMERA_PRESETS[preset];
  const rect =
    spec.zones.find((z) => z.zone === zone) ??
    spec.zones[spec.zones.length - 1];
  if (!rect) return {};
  return {
    left: `${rect.x * 100}%`,
    top: `${rect.y * 100}%`,
    width: `${rect.width * 100}%`,
    height: `${rect.height * 100}%`,
  };
}

export function LiveStudioMonitor({
  cameraPreset,
  cameraImageUrl,
  showSafeZones,
  styleTheme,
  mode,
  card,
  onAir,
  exiting,
}: {
  cameraPreset: LiveCameraPreset;
  cameraImageUrl: string | null;
  showSafeZones: boolean;
  styleTheme: LiveStyleTheme;
  mode: "pgm" | "pvw";
  card: LiveOverlayCard | null;
  onAir: boolean;
  exiting?: boolean;
}) {
  useLocale();
  const spec = LIVE_CAMERA_PRESETS[cameraPreset];
  return (
    <section
      className="ls-monitor-frame"
      data-mode={mode}
      data-on-air={onAir ? "true" : "false"}
      aria-label={
        mode === "pgm"
          ? tr("실시간 송출 화면 미리보기")
          : tr("대기 화면 미리보기")
      }
    >
      <div className="ls-monitor-badge-bar">
        <span className="ls-monitor-tally" data-live={onAir ? "true" : "false"}>
          <Radio size={12} aria-hidden="true" />
          {mode === "pgm"
            ? onAir
              ? tr("ON AIR · 송출 중")
              : tr("PGM · 대기")
            : tr("PVW · 미리보기")}
        </span>
        <span className="ls-monitor-spec">
          1920×1080 · {tr(spec.name)}
          {card?.htmlGraphic ? ` · ${tr("HTML 모션")}` : ""}
        </span>
      </div>
      <div className="ls-screen">
        {cameraImageUrl ? (
          <img
            src={cameraImageUrl}
            alt={tr("스튜디오 카메라 참고 화면")}
            className="ls-camera-photo"
          />
        ) : (
          <CameraBackdropSvg preset={cameraPreset} />
        )}

        {showSafeZones && (
          <div className="ls-safe-layer" aria-hidden="true">
            {spec.speakerMasks.map((mask) => (
              <div
                key={mask.id}
                className="ls-speaker-mask"
                style={{
                  left: `${mask.x * 100}%`,
                  top: `${mask.y * 100}%`,
                  width: `${mask.width * 100}%`,
                  height: `${mask.height * 100}%`,
                }}
              >
                <span>{tr(mask.label)}</span>
              </div>
            ))}
            {spec.zones.map((zone) => (
              <div
                key={zone.id}
                className="ls-zone-guide"
                data-active={card?.zone === zone.zone ? "true" : undefined}
                style={{
                  left: `${zone.x * 100}%`,
                  top: `${zone.y * 100}%`,
                  width: `${zone.width * 100}%`,
                  height: `${zone.height * 100}%`,
                }}
              >
                <span>{tr(zone.label)}</span>
              </div>
            ))}
          </div>
        )}

        {card &&
          (card.htmlGraphic ? (
            <LiveHtmlSandboxLayer
              key={`${card.id}:${card.htmlGraphic.revision}:${mode}`}
              document={card.htmlGraphic}
              action={exiting ? "out" : mode === "pgm" ? "show" : "settle"}
            />
          ) : (
            <div
              className="ls-overlay-slot"
              data-zone={card.zone}
              style={zoneBoxStyle(cameraPreset, card.zone)}
            >
              <div
                className="ls-cg-card"
                data-theme={styleTheme}
                data-kind={card.kind}
                data-exiting={exiting ? "true" : "false"}
              >
                <div className="ls-cg-top">
                  {card.badge && (
                    <span className="ls-cg-badge">{card.badge}</span>
                  )}
                  {card.author && (
                    <span className="ls-cg-author">{card.author}</span>
                  )}
                </div>
                <strong className="ls-cg-headline">{card.headline}</strong>
                {card.subtext && (
                  <p className="ls-cg-subtext">{card.subtext}</p>
                )}
              </div>
            </div>
          ))}

        {!card && (
          <div className="ls-screen-empty">
            <span>
              {mode === "pgm"
                ? tr("송출 중인 자막 없음 · 투명 알파 출력")
                : tr("승인된 대기 큐에서 자막을 선택하세요")}
            </span>
          </div>
        )}
      </div>
    </section>
  );
}
