import {
  LIVE_CAMERA_PRESETS,
  type LiveOutputState,
  liveOutputChannelIdSchema,
  liveOutputStateSchema,
} from "@webcg/contracts";
import { useEffect, useState } from "react";
import { LiveHtmlSandboxLayer } from "./LiveHtmlSandboxLayer";
import "./live-studio.css";

/**
 * Zero-chrome 1920x1080 transparent live output window for Reference/Demo mode
 * and local same-browser OBS preview via BroadcastChannel.
 */
export function LiveStudioOutputPage() {
  const [state, setState] = useState<LiveOutputState | null>(null);
  const [exiting, setExiting] = useState(false);

  useEffect(() => {
    const prevHtmlBg = document.documentElement.style.background;
    const prevBodyBg = document.body.style.background;
    document.documentElement.style.background = "transparent";
    document.body.style.background = "transparent";
    return () => {
      document.documentElement.style.background = prevHtmlBg;
      document.body.style.background = prevBodyBg;
    };
  }, []);

  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    const parsed = liveOutputChannelIdSchema.safeParse(
      query.get("channel") ?? "",
    );
    if (!parsed.success || typeof BroadcastChannel === "undefined") return;
    const channelId = parsed.data;
    const bc = new BroadcastChannel(`webcg-live-studio:${channelId}`);
    let outTimer: ReturnType<typeof setTimeout> | undefined;

    bc.onmessage = (event) => {
      const next = liveOutputStateSchema.safeParse(event.data);
      if (!next.success || next.data.channelId !== channelId) return;
      clearTimeout(outTimer);
      if (next.data.action === "out") {
        setExiting(true);
        outTimer = setTimeout(() => {
          setExiting(false);
          setState({ ...next.data, card: null, action: "idle" });
        }, 220);
        return;
      }
      setExiting(false);
      setState(next.data);
    };

    bc.postMessage({ type: "hello", channelId });
    return () => {
      clearTimeout(outTimer);
      bc.close();
    };
  }, []);

  const card = state?.action === "take" || exiting ? state?.card : null;
  const spec = state ? LIVE_CAMERA_PRESETS[state.cameraPreset] : null;
  const zoneRect =
    card && spec
      ? (spec.zones.find((z) => z.zone === card.zone) ?? spec.zones[0])
      : null;

  return (
    <main
      className="ls-output-window"
      data-has-output={card ? "true" : "false"}
      data-render-engine={card?.htmlGraphic ? "html-sandbox" : "plain-card"}
      aria-live="polite"
    >
      <div className="ls-output-stage">
        {card && state && card.htmlGraphic ? (
          <LiveHtmlSandboxLayer
            key={`${card.id}:${card.htmlGraphic.revision}:${state.revision}`}
            document={card.htmlGraphic}
            action={exiting ? "out" : "show"}
          />
        ) : (
          card &&
          zoneRect &&
          state && (
            <div
              className="ls-overlay-slot"
              data-zone={card.zone}
              style={{
                left: `${zoneRect.x * 100}%`,
                top: `${zoneRect.y * 100}%`,
                width: `${zoneRect.width * 100}%`,
                height: `${zoneRect.height * 100}%`,
              }}
            >
              <div
                className="ls-cg-card"
                data-theme={state.styleTheme}
                data-kind={card.kind}
                data-exiting={exiting ? "true" : "false"}
              >
                {(card.badge || card.author) && (
                  <div className="ls-cg-top">
                    {card.badge && (
                      <span className="ls-cg-badge">{card.badge}</span>
                    )}
                    {card.author && (
                      <span className="ls-cg-author">{card.author}</span>
                    )}
                  </div>
                )}
                <strong className="ls-cg-headline">{card.headline}</strong>
                {card.subtext && (
                  <p className="ls-cg-subtext">{card.subtext}</p>
                )}
              </div>
            </div>
          )
        )}
      </div>
    </main>
  );
}
