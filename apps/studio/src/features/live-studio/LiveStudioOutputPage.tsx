import {
  type LiveOutputCard,
  type LiveOutputState,
  liveOutputChannelIdSchema,
  liveOutputStateSchema,
  resolveLiveCameraLayout,
} from "@webcg/contracts";
import { useEffect, useState } from "react";
import { LiveHtmlSandboxLayer } from "./LiveHtmlSandboxLayer";
import "./live-studio.css";

function extractActiveCards(state: LiveOutputState | null): LiveOutputCard[] {
  if (!state || (state.action !== "take" && state.action !== "out")) {
    return [];
  }
  if (state.layers) {
    const out: LiveOutputCard[] = [];
    for (const zone of ["top", "side", "lower"] as const) {
      const layer = state.layers[zone];
      if (layer) out.push(layer);
    }
    if (out.length > 0) return out;
  }
  return state.card ? [state.card] : [];
}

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
          setState({
            ...next.data,
            card: null,
            layers: { top: null, side: null, lower: null },
            action: "idle",
          });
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

  const cards =
    state?.action === "take" || exiting ? extractActiveCards(state) : [];
  const spec = state
    ? resolveLiveCameraLayout(state.cameraPreset, state.customLayout)
    : null;
  const hasHtml = cards.some((c) => Boolean(c.htmlGraphic));

  return (
    <main
      className="ls-output-window"
      data-has-output={cards.length > 0 ? "true" : "false"}
      data-render-engine={hasHtml ? "html-sandbox" : "plain-card"}
      aria-live="polite"
    >
      <div className="ls-output-stage">
        {state &&
          spec &&
          cards.map((card) => {
            if (card.htmlGraphic) {
              return (
                <LiveHtmlSandboxLayer
                  key={`${card.id}:${card.htmlGraphic.revision}:${card.zone}`}
                  document={card.htmlGraphic}
                  action={exiting ? "out" : "show"}
                />
              );
            }
            const zoneRect =
              spec.zones.find((z) => z.zone === card.zone) ?? spec.zones[0];
            if (!zoneRect) return null;
            return (
              <div
                key={`${card.id}:${card.zone}`}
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
            );
          })}
      </div>
    </main>
  );
}
