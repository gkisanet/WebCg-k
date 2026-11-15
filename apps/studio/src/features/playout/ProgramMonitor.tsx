import {
  canonicalJson,
  isHtmlPlayoutInput,
  isNativeMotionPlayoutInput,
} from "@webcg/contracts";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { tr, useLocale } from "../../i18n";
import type { GraphicApi } from "../../services/api";
import type { CompositionLayer } from "../../services/CompositionRenderer";
import {
  CompositionRenderer,
  type CompositionState,
  compositionKey,
} from "../../services/CompositionRenderer";
import { frozenProgramAssetFetcher } from "../../services/frozen-program-assets";
import { workspaceAssetFetcher } from "../../services/workspace-assets";
import { MixedProgramMonitor } from "./MixedProgramMonitor";
import { MonitorViewport } from "./MonitorViewport";
import { type PgmWatchFrame, pgmWatchIdentityKey } from "./pgm-watch-model";

/** Reconstruct verified observed inputs. Watching never owns the output renderer. */
type MonitorProps = {
  api: GraphicApi;
  frame: PgmWatchFrame | null;
  confirmed: boolean;
  message: string;
  composite: boolean;
  retryVersion: number;
};
export function ProgramMonitor(props: MonitorProps) {
  useLocale();
  if (
    props.frame?.contributors.some((c) => !!c.detail.snapshot.whiteboard) ||
    props.frame?.layers.some(
      (l) => isHtmlPlayoutInput(l.input) || isNativeMotionPlayoutInput(l.input),
    )
  )
    return <MixedProgramMonitor {...props} />;
  const frame = props.frame
    ? {
        ...props.frame,
        layers: props.frame.layers.flatMap((l) =>
          isHtmlPlayoutInput(l.input) ? [] : [{ id: l.id, input: l.input }],
        ),
      }
    : null;
  return <NativeProgramMonitor {...props} frame={frame} />;
}

function NativeProgramMonitor({
  api,
  frame,
  confirmed,
  message,
  composite,
  retryVersion,
}: {
  api: GraphicApi;
  frame:
    | (Omit<PgmWatchFrame, "layers"> & { layers: CompositionLayer[] })
    | null;
  confirmed: boolean;
  message: string;
  composite: boolean;
  retryVersion: number;
}) {
  useLocale();
  const auth = useSyncExternalStore(
    api.session.subscribe,
    api.session.snapshot,
  );
  const canRender = api.allowed() && api.allowed("asset.use");
  const canvas = useRef<HTMLCanvasElement>(null),
    host = useRef<HTMLDivElement>(null);
  const engine = useRef<CompositionRenderer | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [dpr, setDpr] = useState(() => devicePixelRatio);
  const [state, setState] = useState<CompositionState>({
    status: "loading",
    key: "",
    failedIds: [],
  });
  // Refresh confidence without restarting scenes whose verified state and order
  // are unchanged. The exact binding identity fences route/run replacements.
  const signature =
    canRender && frame
      ? canonicalJson({
          contributors: frame.contributors.map(({ detail }) => [
            pgmWatchIdentityKey(detail.observation.identity),
            detail.observation.observed.hash,
          ]),
          paintOrder: frame.paintOrder,
        })
      : "";
  const cached = useRef<{
    signature: string;
    frame: NonNullable<typeof frame>;
  } | null>(null);
  if (!signature || !frame) cached.current = null;
  else if (cached.current?.signature !== signature)
    cached.current = { signature, frame };
  const frozen = cached.current?.frame ?? null;
  const viewport = useMemo(() => ({ ...size, dpr }), [size, dpr]);
  const key = useMemo(
    () =>
      frozen ? compositionKey(frozen.layers, frozen.paintOrder, viewport) : "",
    [frozen, viewport],
  );
  useEffect(() => {
    void retryVersion;
    const node = canvas.current;
    if (!node) return;
    node.width = node.height = 0;
    if (!canRender || !frozen) return;
    const authorized = () =>
      api.session.snapshot() === auth &&
      api.allowed() &&
      api.allowed("asset.use");
    let renderer: CompositionRenderer;
    try {
      const transport = workspaceAssetFetcher({
        apiOrigin: location.origin,
        workspaceId: api.workspace,
        accessToken: () =>
          authorized() ? api.session.accessToken() : Promise.resolve(null),
      });
      renderer = new CompositionRenderer(
        node,
        (next) => {
          if (authorized()) setState(next);
        },
        {
          frozenProgram: true,
          fetchAsset: frozenProgramAssetFetcher({
            manifest: frozen.assets,
            fetchAsset: transport,
            isAuthorized: authorized,
          }),
        },
      );
    } catch {
      setState({
        status: "error",
        key: "",
        failedIds: [],
        get reason() {
          return tr("고정 출력 자산을 확인하지 못했습니다.");
        },
      });
      return;
    }
    engine.current = renderer;
    return () => {
      renderer.dispose();
      engine.current = null;
      node.width = node.height = 0;
    };
  }, [api, auth, canRender, frozen, retryVersion]);
  useEffect(() => {
    const query = matchMedia(`(resolution: ${dpr}dppx)`);
    const update = () => setDpr(devicePixelRatio);
    // Some browser/display changes update DPR without a resize or media-query
    // event. Checking the scalar does not restart unchanged scenes.
    const timer = setInterval(update, 1_000);
    query.addEventListener("change", update);
    window.addEventListener("resize", update);
    window.addEventListener("focus", update);
    return () => {
      clearInterval(timer);
      query.removeEventListener("change", update);
      window.removeEventListener("resize", update);
      window.removeEventListener("focus", update);
    };
  }, [dpr]);
  useEffect(() => {
    if (!host.current) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry)
        setSize({
          width: Math.floor(entry.contentRect.width),
          height: Math.floor(entry.contentRect.height),
        });
    });
    observer.observe(host.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    void auth;
    void retryVersion;
    if (canRender && frozen && size.width > 0 && size.height > 0)
      engine.current?.update(frozen.layers, frozen.paintOrder, viewport);
  }, [auth, canRender, frozen, size, viewport, retryVersion]);
  const ready =
    canRender && !!frozen && state.status === "ready" && state.key === key;
  const hash =
    frozen && !composite
      ? (frozen.contributors[0]?.detail.observation.observed.hash ?? "")
      : "";
  return (
    <MonitorViewport
      rehearsal={
        ready &&
        !!frozen?.layers.length &&
        frozen.contributors[0]?.detail.observation.identity.kind === "rehearsal"
      }
    >
      <div
        className="playout-preview"
        ref={host}
        data-status={ready ? "ready" : "waiting"}
        data-observed-hash={hash}
        data-watch-kind={composite ? "composite" : "project"}
        data-confirmation={confirmed && ready ? "confirmed" : "unconfirmed"}
        data-project-ids={canonicalJson(
          frozen?.contributors.map(
            ({ detail }) => detail.observation.identity.projectId,
          ) ?? [],
        )}
        data-layer-count={frozen?.layers.length ?? 0}
      >
        <canvas
          ref={canvas}
          role="img"
          aria-label={tr("PGM 출력 상태 재현")}
          style={{ visibility: ready ? "visible" : "hidden" }}
        />
        {ready && confirmed && frozen?.layers.length === 0 && (
          <div className="playout-monitor-empty" role="status">
            {tr("현재 출력 없음 · 투명")}
          </div>
        )}
        {(!ready || !confirmed) && (
          <div
            className={`playout-monitor-message${ready ? " playout-monitor-warning" : ""}`}
          >
            <p>
              {!canRender
                ? tr("출력 상태를 재현하려면 자산 사용 권한이 필요합니다.")
                : state.status === "error" && frozen
                  ? (state.reason ??
                    tr("고정 출력의 화면·자산을 준비하지 못했습니다."))
                  : ready
                    ? tr("확인 중단 · 마지막 관측 화면")
                    : message || tr("확인된 출력 자료를 준비하고 있습니다.")}
            </p>
          </div>
        )}
      </div>
    </MonitorViewport>
  );
}
