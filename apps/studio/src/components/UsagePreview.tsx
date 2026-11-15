import {
  canonicalJson,
  type GraphicPublication,
  type GraphicUsage,
} from "@webcg/contracts";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { tr, useTranslator } from "../i18n";
import type { GraphicApi } from "../services/api";
import {
  CompositionRenderer,
  type CompositionState,
  compositionKey,
  type PreviewInput,
} from "../services/CompositionRenderer";
import { useItemPreview } from "../services/useItemPreview";
import { workspaceAssetFetcher } from "../services/workspace-assets";
import { PreviewLoading } from "./PreviewLoading";
import { Button } from "./ui/button";

export type UsagePreviewLayer = { id: string; usage: GraphicUsage };

const pubKey = (b: UsagePreviewLayer) =>
  `${b.usage.instance.definitionRef.id}@${b.usage.instance.definitionRef.revision}`;
type Resolve = (
  id: string,
  signature: string,
  input: PreviewInput | null,
  reason: string,
  loading: boolean,
) => void;
function Layer({
  api,
  block,
  publication,
  receive,
}: {
  api: GraphicApi;
  block: UsagePreviewLayer;
  publication?: GraphicPublication;
  receive: Resolve;
}) {
  const preview = useItemPreview(api, publication, block.usage);
  const input =
      preview.status === "ready"
        ? (preview.motionInput ?? preview.input)
        : null,
    reason = preview.status === "blocked" ? preview.reason : "";
  const signature = canonicalJson([block, publication]);
  useEffect(() => {
    receive(block.id, signature, input, reason, preview.loading);
  }, [block.id, signature, input, reason, preview.loading, receive]);
  return null;
}
export function UsagePreview({
  api,
  blocks,
  publications,
  label = tr("방송 그래픽 미리보기"),
  allowRetry = true,
  onReady,
  playing = true,
  startAt,
  textUpdateScope,
  loadingTarget,
}: {
  api: GraphicApi;
  blocks: UsagePreviewLayer[];
  publications: Map<string, GraphicPublication>;
  label?: string;
  allowRetry?: boolean;
  onReady?: (ready: boolean, error?: string, renderPixels?: number) => void;
  playing?: boolean;
  startAt?: number;
  /** Same selection, publication and photos; only its text may be updating. */
  textUpdateScope?: string;
  loadingTarget?: HTMLElement | null | false;
}) {
  const tr = useTranslator();
  // Polling and parent state updates can recreate the same usage objects. Keep
  // their identity until their contents change, including pending field values.
  const blocksKey = canonicalJson(blocks);
  const stableBlocks = useMemo(
    () => JSON.parse(blocksKey) as UsagePreviewLayer[],
    [blocksKey],
  );
  const [resolved, setResolved] = useState<
    Record<
      string,
      {
        signature: string;
        input: PreviewInput | null;
        reason: string;
        loading: boolean;
      }
    >
  >({});
  const receive = useCallback<Resolve>(
    (id, signature, input, reason, loading) =>
      setResolved((s) =>
        s[id]?.signature === signature &&
        s[id]?.input === input &&
        s[id]?.reason === reason &&
        s[id]?.loading === loading
          ? s
          : { ...s, [id]: { signature, input, reason, loading } },
      ),
    [],
  );
  const canvas = useRef<HTMLCanvasElement>(null),
    host = useRef<HTMLDivElement>(null),
    renderer = useRef<CompositionRenderer | null>(null);
  const [frame, setFrame] = useState<CompositionState>({
    status: "loading",
    key: "",
    failedIds: [],
  });
  const [size, setSize] = useState({ width: 0, height: 0 }),
    [attempt, retry] = useState(0);
  const assetAccess = api.allowed("asset.use");
  const auth = useSyncExternalStore(
    api.session.subscribe,
    api.session.snapshot,
  );
  const scope =
    textUpdateScope === undefined
      ? undefined
      : canonicalJson([
          textUpdateScope,
          stableBlocks.map((block) => publications.get(pubKey(block))),
        ]);
  const lastReady = useRef<{
    api: GraphicApi;
    auth: typeof auth;
    scope: string;
    viewport: string;
  } | null>(null);
  const viewportIdentity = useRef("");
  const playingRef = useRef(playing);
  playingRef.current = playing;
  useEffect(() => {
    if (!canvas.current) return;
    lastReady.current = null;
    const r = new CompositionRenderer(
      canvas.current,
      (state) => {
        if (state.status === "ready" && scope !== undefined)
          lastReady.current = {
            api,
            auth,
            scope,
            viewport: viewportIdentity.current,
          };
        if (state.status === "error") lastReady.current = null;
        setFrame(state);
      },
      {
        playing: playingRef.current,
        retainFrame: scope !== undefined,
        fetchAsset: workspaceAssetFetcher({
          apiOrigin: location.origin,
          workspaceId: api.workspace,
          accessToken: () =>
            assetAccess &&
            api.session.snapshot() === auth &&
            api.allowed("asset.use")
              ? api.session.accessToken()
              : Promise.resolve(null),
        }),
      },
    );
    renderer.current = r;
    return () => {
      r.dispose();
      renderer.current = null;
      lastReady.current = null;
    };
  }, [api, assetAccess, auth, scope]);
  useEffect(() => {
    void api;
    void assetAccess;
    void auth;
    renderer.current?.setPlaying(playing, startAt);
  }, [playing, startAt, api, assetAccess, auth]);
  useEffect(() => {
    if (!host.current) return;
    const observer = new ResizeObserver(([e]) => {
      if (!e) return;
      const width = Math.floor(e.contentRect.width),
        height = Math.floor(e.contentRect.height);
      setSize((previous) =>
        previous.width === width && previous.height === height
          ? previous
          : { width, height },
      );
    });
    observer.observe(host.current);
    return () => observer.disconnect();
  }, []);
  const { layers, reason, resolving, pending } = useMemo(() => {
    const layers: Array<{ id: string; input: PreviewInput }> = [];
    if (!stableBlocks.length)
      return {
        layers,
        get reason() {
          return tr("미리볼 그래픽을 선택하세요.");
        },
      };
    for (const block of stableBlocks) {
      const value = resolved[block.id];
      if (!publications.has(pubKey(block)))
        return {
          layers: [],
          get reason() {
            return tr("게시본을 불러오는 중");
          },
          pending: true,
        };
      if (
        value?.signature !==
        canonicalJson([block, publications.get(pubKey(block))])
      )
        return {
          layers: [],
          get reason() {
            return tr("미리보기를 준비하고 있습니다.");
          },
          resolving: true,
          pending: true,
        };
      if (!value.input)
        return { layers: [], reason: value.reason, pending: value.loading };
      layers.push({ id: block.id, input: value.input });
    }
    return { layers, reason: "" };
  }, [stableBlocks, resolved, publications, tr]);
  const order = useMemo(() => stableBlocks.map((b) => b.id), [stableBlocks]);
  const viewport = useMemo(() => ({ ...size, dpr: devicePixelRatio }), [size]);
  const viewportKey = canonicalJson(viewport);
  viewportIdentity.current = viewportKey;
  useEffect(() => {
    void attempt;
    void api;
    void assetAccess;
    void auth;
    if (reason || size.width < 1 || size.height < 1) {
      const prepared = lastReady.current;
      if (
        !resolving ||
        scope === undefined ||
        prepared?.scope !== scope ||
        prepared.api !== api ||
        prepared.auth !== auth ||
        prepared.viewport !== viewportKey ||
        size.width < 1 ||
        size.height < 1
      ) {
        lastReady.current = null;
        renderer.current?.clear(order);
      }
    } else renderer.current?.update(layers, order, viewport);
  }, [
    reason,
    resolving,
    layers,
    order,
    viewport,
    viewportKey,
    size,
    attempt,
    api,
    assetAccess,
    auth,
    scope,
  ]);
  const expected =
    !reason && size.width > 0 ? compositionKey(layers, order, viewport) : "";
  const ready =
    !!expected &&
    frame.status === "ready" &&
    frame.key === expected &&
    (scope === undefined ||
      (lastReady.current?.scope === scope &&
        lastReady.current.api === api &&
        lastReady.current.auth === auth &&
        lastReady.current.viewport === viewportKey &&
        assetAccess));
  const retaining =
    scope !== undefined &&
    lastReady.current?.scope === scope &&
    lastReady.current.api === api &&
    lastReady.current.auth === auth &&
    lastReady.current.viewport === viewportKey &&
    assetAccess &&
    frame.status !== "error" &&
    (!reason || resolving);
  const visible = ready || retaining;
  const error = pending
    ? ""
    : reason ||
      (frame.status === "error"
        ? (frame.reason ?? "폰트·사진 준비를 확인하세요.")
        : "");
  const loading = !ready && stableBlocks.length > 0 && !error;
  useEffect(
    () =>
      onReady?.(
        ready,
        error || undefined,
        ready ? frame.renderPixels : undefined,
      ),
    [ready, error, frame.renderPixels, onReady],
  );
  return (
    <div
      className="playout-preview"
      ref={host}
      data-status={ready ? "ready" : retaining ? "updating" : "waiting"}
    >
      {stableBlocks.map((block) => (
        <Layer
          key={`${block.id}:${attempt}`}
          api={api}
          block={block}
          publication={publications.get(pubKey(block))}
          receive={receive}
        />
      ))}
      <canvas
        ref={canvas}
        role="img"
        aria-label={label}
        style={{ visibility: visible ? "visible" : "hidden" }}
      />
      {!visible && !loading && (
        <div className="playout-monitor-message">
          <p role={frame.status === "error" ? "alert" : "status"}>
            {tr(error)}
          </p>
          {allowRetry && (
            <Button
              variant="outline"
              type="button"
              onClick={() => retry((n) => n + 1)}
            >
              {tr("다시 확인")}
            </Button>
          )}
        </div>
      )}
      <PreviewLoading loading={loading} target={loadingTarget} />
    </div>
  );
}
