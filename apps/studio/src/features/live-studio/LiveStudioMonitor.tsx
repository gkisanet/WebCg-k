import {
  type LiveCameraPreset,
  type LiveCustomLayout,
  type LiveOverlayZone,
  type LiveQueueItem,
  type LiveStyleTheme,
  resolveLiveCameraLayout,
} from "@webcg/contracts";
import { Radio, X } from "lucide-react";
import { useRef, useState } from "react";
import { tr, useLocale } from "../../i18n";
import { ReferenceMediaLayer } from "../preview-backdrop/ReferenceBackdropControls";
import type { ReferenceBackdropState } from "../preview-backdrop/useReferenceBackdropMedia";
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

function CameraBackdropSvg({
  preset,
  speakerMasks,
}: {
  preset: LiveCameraPreset;
  speakerMasks: ReadonlyArray<{
    id: string;
    label: string;
    x: number;
    y: number;
    width: number;
    height: number;
  }>;
}) {
  return (
    <svg
      className="ls-camera-svg"
      viewBox="0 0 1920 1080"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="ls-studio-bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#121a28" />
          <stop offset="100%" stopColor="#080c14" />
        </linearGradient>
        <pattern
          id="ls-optical-grid"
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
      <rect width="1920" height="1080" fill="url(#ls-studio-bg)" />
      <rect width="1920" height="1080" fill="url(#ls-optical-grid)" />

      {/* 93% Action-Safe & 90% Title-Safe broadcast viewfinder guides */}
      <rect
        x="67"
        y="38"
        width="1786"
        height="1004"
        fill="none"
        stroke="rgba(148, 163, 184, 0.16)"
        strokeWidth="1"
        strokeDasharray="10 8"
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
      <path
        d="M936 540H984M960 516V564"
        stroke="rgba(226, 232, 240, 0.24)"
        strokeWidth="1.5"
      />

      {speakerMasks.map((mask, idx) => {
        const px = mask.x * 1920;
        const py = mask.y * 1080;
        const pw = mask.width * 1920;
        const ph = mask.height * 1080;
        const cx = px + pw / 2;
        const cy = py + ph * 0.36;
        return (
          <g key={mask.id} opacity="0.72">
            <rect
              x={px}
              y={py}
              width={pw}
              height={ph}
              fill="rgba(30, 41, 59, 0.34)"
              stroke="rgba(148, 163, 184, 0.22)"
              strokeWidth="1.5"
            />
            <path
              d={`M${cx - 24} ${cy}H${cx + 24}M${cx} ${cy - 24}V${cy + 24}`}
              stroke="rgba(203, 213, 225, 0.32)"
              strokeWidth="1.5"
            />
            <text
              x={px + 18}
              y={py + 32}
              fill="rgba(203, 213, 225, 0.54)"
              fontSize="15"
              letterSpacing="2.5"
            >
              {preset === "sports-wide" ? "PGM PITCH" : `CAM ${idx + 1}`}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

type DragTarget = {
  kind: "zone" | "mask";
  id: string;
  mode: "move" | "resize";
  startX: number;
  startY: number;
  orig: { x: number; y: number; width: number; height: number };
};

const clamp3 = (n: number) => Math.round(n * 1000) / 1000;

export function LiveStudioMonitor({
  cameraPreset,
  customLayout,
  editLayout = false,
  onUpdateLayout,
  cameraImageUrl,
  referenceMedia,
  showSafeZones,
  styleTheme,
  mode,
  card,
  cards,
  onAir,
  exiting,
}: {
  cameraPreset: LiveCameraPreset;
  customLayout?: LiveCustomLayout | null;
  editLayout?: boolean;
  onUpdateLayout?: (next: LiveCustomLayout) => void;
  cameraImageUrl: string | null;
  referenceMedia?: ReferenceBackdropState | null;
  showSafeZones: boolean;
  styleTheme: LiveStyleTheme;
  mode: "pgm" | "pvw";
  card: LiveOverlayCard | null;
  cards?: readonly LiveOverlayCard[];
  onAir: boolean;
  exiting?: boolean;
}) {
  useLocale();
  const screenRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<DragTarget | null>(null);
  const spec = resolveLiveCameraLayout(cameraPreset, customLayout);
  const activeCards = cards ?? (card ? [card] : []);

  const zoneBoxStyle = (zone: LiveOverlayZone): React.CSSProperties => {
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
  };

  const commitPointerDrag = (clientX: number, clientY: number) => {
    if (!drag || !onUpdateLayout || !screenRef.current) return;
    const rect = screenRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const dx = (clientX - drag.startX) / rect.width;
    const dy = (clientY - drag.startY) / rect.height;

    const patchRect = <
      T extends {
        x: number;
        y: number;
        width: number;
        height: number;
      },
    >(
      box: T,
    ): T => {
      if (drag.mode === "move") {
        const nextX = clamp3(
          Math.max(0, Math.min(1 - drag.orig.width, drag.orig.x + dx)),
        );
        const nextY = clamp3(
          Math.max(0, Math.min(1 - drag.orig.height, drag.orig.y + dy)),
        );
        return { ...box, x: nextX, y: nextY };
      }
      const nextW = clamp3(
        Math.max(0.06, Math.min(1 - drag.orig.x, drag.orig.width + dx)),
      );
      const nextH = clamp3(
        Math.max(0.05, Math.min(1 - drag.orig.y, drag.orig.height + dy)),
      );
      return { ...box, width: nextW, height: nextH };
    };

    if (drag.kind === "zone") {
      onUpdateLayout({
        name: spec.name,
        zones: spec.zones.map((z) => (z.id === drag.id ? patchRect(z) : z)),
        speakerMasks: spec.speakerMasks,
      });
    } else {
      onUpdateLayout({
        name: spec.name,
        zones: spec.zones,
        speakerMasks: spec.speakerMasks.map((m) =>
          m.id === drag.id ? patchRect(m) : m,
        ),
      });
    }
  };

  const beginDrag = (
    event: React.PointerEvent<HTMLElement>,
    kind: "zone" | "mask",
    id: string,
    modeKind: "move" | "resize",
    orig: { x: number; y: number; width: number; height: number },
  ) => {
    if (!editLayout || !onUpdateLayout) return;
    event.stopPropagation();
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    setDrag({
      kind,
      id,
      mode: modeKind,
      startX: event.clientX,
      startY: event.clientY,
      orig,
    });
  };

  const removeMask = (maskId: string) => {
    if (!onUpdateLayout) return;
    onUpdateLayout({
      name: spec.name,
      zones: spec.zones,
      speakerMasks: spec.speakerMasks.filter((m) => m.id !== maskId),
    });
  };

  const hasCustomMedia = referenceMedia && referenceMedia.kind !== "none";
  const hasHtmlLayer = activeCards.some((c) => Boolean(c.htmlGraphic));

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
          1920×1080 · {spec.isCustom ? spec.name : tr(spec.name)}
          {activeCards.length > 1
            ? ` · ${tr("{{value0}} 레이어", { value0: activeCards.length })}`
            : hasHtmlLayer
              ? ` · ${tr("HTML 모션")}`
              : ""}
        </span>
      </div>
      <div
        ref={screenRef}
        className="ls-screen"
        data-editing={editLayout ? "true" : undefined}
        onPointerMove={(e) => {
          if (drag) commitPointerDrag(e.clientX, e.clientY);
        }}
        onPointerUp={() => setDrag(null)}
        onPointerCancel={() => setDrag(null)}
      >
        {hasCustomMedia && referenceMedia ? (
          <ReferenceMediaLayer
            state={referenceMedia}
            className="ls-camera-photo"
            alt={tr("스튜디오 카메라 참고 화면")}
          />
        ) : cameraImageUrl ? (
          <img
            src={cameraImageUrl}
            alt={tr("스튜디오 카메라 참고 화면")}
            className="ls-camera-photo"
          />
        ) : (
          <CameraBackdropSvg
            preset={cameraPreset}
            speakerMasks={spec.speakerMasks}
          />
        )}

        {(showSafeZones || editLayout) && (
          <div
            className="ls-safe-layer"
            data-interactive={editLayout ? "true" : undefined}
            aria-hidden={!editLayout}
          >
            {spec.speakerMasks.map((mask) => (
              <div
                key={mask.id}
                className="ls-speaker-mask"
                data-editable={editLayout ? "true" : undefined}
                style={{
                  left: `${mask.x * 100}%`,
                  top: `${mask.y * 100}%`,
                  width: `${mask.width * 100}%`,
                  height: `${mask.height * 100}%`,
                }}
                onPointerDown={(e) =>
                  beginDrag(e, "mask", mask.id, "move", mask)
                }
              >
                <span>{spec.isCustom ? mask.label : tr(mask.label)}</span>
                {editLayout && (
                  <>
                    <button
                      type="button"
                      className="ls-mask-remove"
                      aria-label={tr("보호 영역 제거")}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        removeMask(mask.id);
                      }}
                    >
                      <X size={10} />
                    </button>
                    <span
                      className="ls-guide-resize"
                      onPointerDown={(e) =>
                        beginDrag(e, "mask", mask.id, "resize", mask)
                      }
                    />
                  </>
                )}
              </div>
            ))}
            {spec.zones.map((zone) => {
              const isActiveZone = activeCards.some(
                (entry) => entry.zone === zone.zone,
              );
              return (
                <div
                  key={zone.id}
                  className="ls-zone-guide"
                  data-active={isActiveZone ? "true" : undefined}
                  data-editable={editLayout ? "true" : undefined}
                  style={{
                    left: `${zone.x * 100}%`,
                    top: `${zone.y * 100}%`,
                    width: `${zone.width * 100}%`,
                    height: `${zone.height * 100}%`,
                  }}
                  onPointerDown={(e) =>
                    beginDrag(e, "zone", zone.id, "move", zone)
                  }
                >
                  <span>{spec.isCustom ? zone.label : tr(zone.label)}</span>
                  {editLayout && (
                    <span
                      className="ls-guide-resize"
                      onPointerDown={(e) =>
                        beginDrag(e, "zone", zone.id, "resize", zone)
                      }
                    />
                  )}
                </div>
              );
            })}
          </div>
        )}

        {activeCards.map((entry) =>
          entry.htmlGraphic ? (
            <LiveHtmlSandboxLayer
              key={`${entry.id}:${entry.htmlGraphic.revision}:${mode}:${entry.zone}`}
              document={entry.htmlGraphic}
              action={exiting ? "out" : mode === "pgm" ? "show" : "settle"}
            />
          ) : (
            <div
              key={`${entry.id}:${entry.zone}`}
              className="ls-overlay-slot"
              data-zone={entry.zone}
              style={zoneBoxStyle(entry.zone)}
            >
              <div
                className="ls-cg-card"
                data-theme={styleTheme}
                data-kind={entry.kind}
                data-exiting={exiting ? "true" : "false"}
              >
                {(entry.badge || entry.author) && (
                  <div className="ls-cg-top">
                    {entry.badge && (
                      <span className="ls-cg-badge">{entry.badge}</span>
                    )}
                    {entry.author && (
                      <span className="ls-cg-author">{entry.author}</span>
                    )}
                  </div>
                )}
                <strong className="ls-cg-headline">{entry.headline}</strong>
                {entry.subtext && (
                  <p className="ls-cg-subtext">{entry.subtext}</p>
                )}
              </div>
            </div>
          ),
        )}

        {activeCards.length === 0 && (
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
