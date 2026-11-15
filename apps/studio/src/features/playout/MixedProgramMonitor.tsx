import type { WhiteboardOutput } from "@webcg/contracts";
import {
  canonicalJson,
  isHtmlPlayoutInput,
  isNativeMotionPlayoutInput,
  type PlayoutMotionSample,
  type PlayoutRenderInput,
  playoutRenderInputKey,
  type RenderInput,
} from "@webcg/contracts";
import { paintBoard } from "@webcg/scene/whiteboard";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { tr, useLocale } from "../../i18n";
import type { GraphicApi } from "../../services/api";
import {
  CompositionRenderer,
  compositionKey,
} from "../../services/CompositionRenderer";
import { frozenProgramAssetFetcher } from "../../services/frozen-program-assets";
import { workspaceAssetFetcher } from "../../services/workspace-assets";
import { HtmlRuntimeLayer } from "./HtmlPreviewLayer";
import { MonitorViewport } from "./MonitorViewport";
import { NativeMotionObserved } from "./NativeMotionObserved";
import type { PgmWatchFrame } from "./pgm-watch-model";

type Props = {
  api: GraphicApi;
  frame: PgmWatchFrame | null;
  confirmed: boolean;
  message: string;
  composite: boolean;
  retryVersion: number;
};
type Notify = (
  id: string,
  stamp: string,
  ready: boolean,
  error?: string,
) => void;
function BoardLayer({ board }: { board: WhiteboardOutput }) {
  useLocale();
  const canvas = useRef<HTMLCanvasElement>(null);
  const painted = useRef("");
  useEffect(() => {
    const key = `${board.executionId}:${board.revision}`;
    if (canvas.current && painted.current !== key) {
      paintBoard(canvas.current, board.content.strokes);
      painted.current = key;
    }
  }, [board]);
  return (
    <canvas
      ref={canvas}
      data-whiteboard-output="true"
      width={board.content.width}
      height={board.content.height}
      style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }}
      aria-label={tr("PGM 판서 출력 상태")}
    />
  );
}
function NativeLayer({
  api,
  input,
  id,
  frame,
  notify,
  stamp,
  authorized,
}: {
  api: GraphicApi;
  input: RenderInput;
  id: string;
  frame: PgmWatchFrame;
  notify: (ready: boolean, error?: string) => void;
  stamp: string;
  authorized: () => boolean;
}) {
  useLocale();
  const host = useRef<HTMLDivElement>(null),
    canvas = useRef<HTMLCanvasElement>(null);
  const latest = useRef({ input, frame, notify });
  latest.current = { input, frame, notify };
  useEffect(() => {
    void stamp;
    const node = canvas.current,
      container = host.current;
    if (!node || !container) return;
    const { input, frame, notify } = latest.current;
    let expected = "",
      stopped = false;
    const fetchAsset = workspaceAssetFetcher({
      apiOrigin: location.origin,
      workspaceId: api.workspace,
      accessToken: () =>
        authorized() ? api.session.accessToken() : Promise.resolve(null),
    });
    const engine = new CompositionRenderer(
      node,
      (state) => {
        if (!stopped && authorized())
          notify(
            state.status === "ready" && state.key === expected,
            state.status === "error" ? state.reason : undefined,
          );
      },
      {
        frozenProgram: true,
        fetchAsset: frozenProgramAssetFetcher({
          manifest: frame.assets,
          fetchAsset,
          isAuthorized: authorized,
        }),
      },
    );
    const update = () => {
      if (!authorized()) return;
      const viewport = {
        width: container.clientWidth,
        height: container.clientHeight,
        dpr: devicePixelRatio,
      };
      if (viewport.width < 1 || viewport.height < 1) return;
      expected = compositionKey([{ id, input }], [id], viewport);
      notify(false);
      engine.update([{ id, input }], [id], viewport);
    };
    const observer = new ResizeObserver(update);
    observer.observe(container);
    window.addEventListener("resize", update);
    update();
    return () => {
      stopped = true;
      observer.disconnect();
      window.removeEventListener("resize", update);
      engine.dispose();
    };
  }, [api, id, stamp, authorized]);
  return (
    <div ref={host} style={{ position: "absolute", inset: 0 }}>
      <canvas ref={canvas} role="img" aria-label={tr("PGM 정적 레이어")} />
    </div>
  );
}
function Layer({
  api,
  layer,
  frame,
  stamp,
  notify,
  authorized,
}: {
  api: GraphicApi;
  layer: {
    id: string;
    input: PlayoutRenderInput;
    motion?: PlayoutMotionSample;
  };
  frame: PgmWatchFrame;
  stamp: string;
  notify: Notify;
  authorized: () => boolean;
}) {
  useLocale();
  const receive = useCallback(
    (ready: boolean, error?: string) => notify(layer.id, stamp, ready, error),
    [notify, layer.id, stamp],
  );
  return (
    <div style={{ position: "absolute", inset: 0 }}>
      {isHtmlPlayoutInput(layer.input) ? (
        <HtmlRuntimeLayer
          input={layer.input}
          label={tr("PGM HTML 출력 상태 재현")}
          onReady={receive}
        />
      ) : isNativeMotionPlayoutInput(layer.input) ? (
        <NativeMotionObserved
          api={api}
          input={layer.input}
          sample={layer.motion}
          frame={frame}
          stamp={stamp}
          notify={receive}
          authorized={authorized}
        />
      ) : (
        <NativeLayer
          api={api}
          id={layer.id}
          input={layer.input}
          frame={frame}
          notify={receive}
          stamp={stamp}
          authorized={authorized}
        />
      )}
    </div>
  );
}

/** A personal reconstruction of the exact observed document/data/step, without
 * controller authority or output acknowledgements. Project tabs retain order. */
export function MixedProgramMonitor({
  api,
  frame,
  confirmed,
  message,
  composite,
  retryVersion,
}: Props) {
  useLocale();
  const auth = useSyncExternalStore(
    api.session.subscribe,
    api.session.snapshot,
  );
  const canRender = api.allowed() && api.allowed("asset.use");
  const authorized = useCallback(
    () =>
      api.session.snapshot() === auth &&
      api.allowed() &&
      api.allowed("asset.use"),
    [api, auth],
  );
  const [states, setStates] = useState<
    Record<string, { stamp: string; ready: boolean; error: string }>
  >({});
  const notify = useCallback<Notify>(
    (id, stamp, ready, error = "") =>
      setStates((old) =>
        old[id]?.stamp === stamp &&
        old[id]?.ready === ready &&
        old[id]?.error === error
          ? old
          : { ...old, [id]: { stamp, ready, error } },
      ),
    [],
  );
  const stamp = (layer: { id: string; input: PlayoutRenderInput }) =>
    canonicalJson([
      retryVersion,
      layer.id,
      playoutRenderInputKey(layer.input),
      frame?.assets,
    ]);
  const layers = frame
    ? frame.paintOrder
        .map((id) => frame.layers.find((l) => l.id === id))
        .filter((l) => l !== undefined)
    : [];
  const ready =
    canRender &&
    !!frame &&
    layers.every(
      (l) => states[l.id]?.stamp === stamp(l) && states[l.id]?.ready,
    );
  const error = layers
    .map((l) => (states[l.id]?.stamp === stamp(l) ? states[l.id]?.error : ""))
    .find(Boolean);
  return (
    <MonitorViewport
      rehearsal={
        ready &&
        !!frame?.contributors.some(
          (c) =>
            c.detail.observation.identity.kind === "rehearsal" &&
            (c.detail.snapshot.layers.length > 0 ||
              !!c.detail.snapshot.whiteboard),
        )
      }
    >
      <div
        className="playout-preview"
        data-status={ready ? "ready" : "waiting"}
        data-observed-hash={
          frame && !composite
            ? (frame.contributors[0]?.detail.observation.observed.hash ?? "")
            : ""
        }
        data-watch-kind={composite ? "composite" : "project"}
        data-confirmation={confirmed && ready ? "confirmed" : "unconfirmed"}
        data-project-ids={canonicalJson(
          frame?.contributors.map(
            (c) => c.detail.observation.identity.projectId,
          ) ?? [],
        )}
        data-layer-count={layers.length}
      >
        <div
          role="img"
          aria-label={tr("PGM 출력 상태 재현")}
          style={{
            position: "absolute",
            inset: 0,
            opacity: ready ? 1 : 0,
            pointerEvents: "none",
          }}
        >
          {canRender &&
            frame?.contributors.flatMap((c) => {
              const sessionId = c.detail.observation.identity.sessionId;
              const planes = layers
                .filter(
                  (layer) =>
                    frame.sourceMap[layer.id]?.identity.sessionId === sessionId,
                )
                .map((layer) => (
                  <Layer
                    key={`${layer.id}:${retryVersion}`}
                    api={api}
                    layer={layer}
                    frame={frame}
                    stamp={stamp(layer)}
                    notify={notify}
                    authorized={authorized}
                  />
                ));
              if (c.detail.snapshot.whiteboard)
                planes.push(
                  <BoardLayer
                    key={`board:${sessionId}`}
                    board={c.detail.snapshot.whiteboard}
                  />,
                );
              return planes;
            })}
        </div>
        {(!ready || !confirmed) && (
          <div
            className={`playout-monitor-message${ready ? " playout-monitor-warning" : ""}`}
          >
            <p>
              {!canRender
                ? tr("출력 상태를 재현하려면 자산 사용 권한이 필요합니다.")
                : error ||
                  (ready
                    ? tr("확인 중단 · 마지막 관측 화면")
                    : message ||
                      tr("확인된 HTML·정적 출력을 준비하고 있습니다."))}
            </p>
          </div>
        )}
      </div>
    </MonitorViewport>
  );
}
