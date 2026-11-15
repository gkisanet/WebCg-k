import {
  canonicalJson,
  type GraphicPublication,
  type HtmlGraphicPublication,
  isCuesheetHtml,
  type PlayoutBlock,
  playoutUsageReference,
} from "@webcg/contracts";
import { MAX_RENDER_PIXELS } from "@webcg/scene";
import {
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  type HtmlLayerControl,
  type HtmlLayerPlayback,
  HtmlPreviewLayer,
} from "../features/playout/HtmlPreviewLayer";
import { tr, useLocale } from "../i18n";
import type { GraphicApi } from "../services/api";
import { PreviewLoading } from "./PreviewLoading";
import { UsagePreview } from "./UsagePreview";
import { Button } from "./ui/button";

export type MixedPreviewLayer = Pick<
  PlayoutBlock,
  "id" | "usage" | "transitions"
>;
export type MixedPreviewControl = HtmlLayerControl & { restart: () => void };
type Props = {
  api: GraphicApi;
  serverNow?: () => number;
  blocks: MixedPreviewLayer[];
  publications: Map<string, GraphicPublication>;
  htmlPublications?: Map<string, HtmlGraphicPublication>;
  label: string;
  retryLabel?: string;
  error?: string;
  onRetry?: () => void;
  control?: RefObject<MixedPreviewControl | null>;
  controlLayerId?: string;
  onHtmlState?: (state: HtmlLayerPlayback) => void;
  onReady?: (ready: boolean) => void;
  onPrepared?: (ready: boolean, renderPixels: number) => void;
  onError?: (error: string) => void;
  active?: boolean;
  loadingTarget?: HTMLElement | null | false;
};
type Ready = {
  prepared: boolean;
  ready: boolean;
  error: string;
  pixels: number;
};
type Receive = (
  id: string,
  phase: "prepared" | "ready" | "native",
  ready: boolean,
  error?: string,
  pixels?: number,
) => void;
const pubKey = (block: MixedPreviewLayer) => {
  const ref = playoutUsageReference(block.usage);
  return `${ref.id}@${ref.revision}`;
};

function Layer({
  block,
  props,
  receive,
  htmlActive,
  playing,
  startAt,
  restart,
}: {
  block: MixedPreviewLayer;
  props: Props;
  receive: Receive;
  htmlActive: boolean;
  playing: boolean;
  startAt: number;
  restart: () => void;
}) {
  useLocale();
  const control = props.control;
  const register = useCallback(
    (value: HtmlLayerControl | null) => {
      if (control)
        control.current = value
          ? { ...value, restart }
          : { run: async () => {}, restart };
    },
    [control, restart],
  );
  const htmlReady = useCallback(
    (ready: boolean, error?: string) =>
      receive(block.id, "ready", ready, error),
    [block.id, receive],
  );
  const htmlPrepared = useCallback(
    (ready: boolean, error?: string, pixels?: number) =>
      receive(block.id, "prepared", ready, error, pixels),
    [block.id, receive],
  );
  const nativeReady = useCallback(
    (ready: boolean, error?: string, pixels?: number) =>
      receive(block.id, "native", ready, error, pixels),
    [block.id, receive],
  );
  return (
    <div
      className="playout-preview-layer"
      data-preview-layer={block.id}
      style={{ position: "absolute", inset: 0 }}
    >
      {isCuesheetHtml(block.usage) ? (
        <HtmlPreviewLayer
          serverNow={props.serverNow}
          item={block.usage}
          transitions={block.transitions}
          publication={props.htmlPublications?.get(pubKey(block))}
          active={htmlActive}
          onPrepared={htmlPrepared}
          onReady={htmlReady}
          onControl={props.controlLayerId === block.id ? register : undefined}
          onPlayback={
            props.controlLayerId === block.id ? props.onHtmlState : undefined
          }
        />
      ) : (
        <UsagePreview
          api={props.api}
          blocks={[{ id: block.id, usage: block.usage }]}
          publications={props.publications}
          label={`${props.label} · ${block.id}`}
          allowRetry={false}
          loadingTarget={false}
          playing={playing}
          startAt={startAt}
          onReady={nativeReady}
        />
      )}
    </div>
  );
}

/** Explicit paint order, isolated HTML, and one preparation barrier for personal
 * previews. A changed selection/input starts a fresh generation at time zero. */
export function MixedUsagePreview(props: Props) {
  useLocale();
  const [attempt, retry] = useState(0);
  const restart = useCallback(() => retry((n) => n + 1), []);
  const control = props.control;
  useEffect(() => {
    if (control) control.current = { run: async () => {}, restart };
    return () => {
      if (control) control.current = null;
    };
  }, [control, restart]);
  const auth = useSyncExternalStore(
    props.api.session.subscribe,
    props.api.session.snapshot,
  );
  const key = canonicalJson([
    props.blocks.map((block) =>
      isCuesheetHtml(block.usage)
        ? { ...block, usage: { ...block.usage, htmlStep: "", htmlInputs: {} } }
        : block,
    ),
    props.blocks.map((b) =>
      isCuesheetHtml(b.usage)
        ? (props.htmlPublications?.get(pubKey(b)) ?? null)
        : (props.publications.get(pubKey(b)) ?? null),
    ),
    props.label,
    attempt,
  ]);
  const generation = useRef({ key, auth, api: props.api, id: 0 });
  if (
    generation.current.key !== key ||
    generation.current.auth !== auth ||
    generation.current.api !== props.api
  )
    generation.current = {
      key,
      auth,
      api: props.api,
      id: generation.current.id + 1,
    };
  const id = generation.current.id;
  const [receipt, setReceipt] = useState<{
    id: number;
    values: Record<string, Ready>;
  }>({ id: -1, values: {} });
  const receive = useCallback<Receive>(
    (layerId, phase, ready, error = "", pixels) => {
      if (generation.current.id !== id) return;
      setReceipt((old) => {
        const values = old.id === id ? old.values : {};
        const previous = values[layerId] ?? {
          prepared: false,
          ready: false,
          error: "",
          pixels: 0,
        };
        const next = {
          prepared: phase === "ready" ? previous.prepared : ready,
          ready: phase === "prepared" ? previous.ready && ready : ready,
          error,
          pixels: pixels ?? previous.pixels,
        };
        if (canonicalJson(previous) === canonicalJson(next) && old.id === id)
          return old;
        return { id, values: { ...values, [layerId]: next } };
      });
    },
    [id],
  );
  const states = receipt.id === id ? receipt.values : {};
  const blocksKey = canonicalJson(props.blocks);
  const blocks = useMemo(
    () => JSON.parse(blocksKey) as MixedPreviewLayer[],
    [blocksKey],
  );
  const ids = new Set(blocks.map((b) => b.id));
  const error =
    props.error ||
    (!props.api.allowed("asset.use") ? "자산 접근을 다시 확인하세요." : "") ||
    (blocks.length > 16 || ids.size !== blocks.length
      ? "최대 16개 그래픽의 합성 순서를 확인하세요."
      : "") ||
    blocks.map((b) => states[b.id]?.error).find(Boolean) ||
    (blocks.reduce((sum, b) => sum + (states[b.id]?.pixels ?? 0), 0) >
    MAX_RENDER_PIXELS
      ? "그래픽 효과를 포함한 합성 메모리 한도를 넘었습니다."
      : "");
  const prepared =
    blocks.length > 0 && !error && blocks.every((b) => states[b.id]?.prepared);
  const ready = prepared && blocks.every((b) => states[b.id]?.ready);
  const onError = props.onError;
  useEffect(() => onError?.(error), [error, onError]);
  const onPrepared = props.onPrepared;
  const renderPixels = blocks.reduce(
    (sum, b) => sum + (states[b.id]?.pixels ?? 0),
    0,
  );
  useEffect(
    () => onPrepared?.(prepared, renderPixels),
    [prepared, renderPixels, onPrepared],
  );
  const onReady = props.onReady;
  useEffect(() => onReady?.(ready), [ready, onReady]);
  const playing = prepared && props.active !== false;
  const startAt = useMemo(() => {
    void playing;
    void id;
    return performance.now();
  }, [playing, id]);
  return (
    <div
      className="playout-preview"
      data-status={ready ? "ready" : "waiting"}
      role="img"
      aria-label={props.label}
    >
      <div
        style={{
          position: "absolute",
          inset: 0,
          opacity: prepared ? 1 : 0,
          pointerEvents: "none",
        }}
      >
        {blocks.length <= 16 &&
          ids.size === blocks.length &&
          props.api.allowed("asset.use") &&
          blocks.map((block) => (
            <Layer
              key={`${id}:${block.id}`}
              block={block}
              props={props}
              receive={receive}
              htmlActive={prepared && props.active !== false}
              playing={playing}
              startAt={startAt}
              restart={restart}
            />
          ))}
      </div>
      {!prepared && (error || !blocks.length) && (
        <div
          className="playout-monitor-message"
          role={error ? "alert" : "status"}
        >
          <p>{error || tr("이 위치에 그래픽이 없습니다.")}</p>
          {!!blocks.length && (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                props.onRetry?.();
                retry((n) => n + 1);
              }}
            >
              {props.retryLabel ?? tr("다시 확인")}
            </Button>
          )}
        </div>
      )}
      <PreviewLoading
        loading={!!blocks.length && !prepared && !error}
        target={props.loadingTarget}
      />
    </div>
  );
}
