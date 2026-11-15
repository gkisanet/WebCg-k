import {
  canonicalJson,
  type HtmlCuesheetUsage,
  type HtmlGraphicPublication,
  type PlayoutTransitions,
  resolveHtmlCuesheetUsage,
} from "@webcg/contracts";
import { useEffect, useRef, useState } from "react";
import { tr, useLocale } from "../../i18n";
import { useHtmlAssets } from "../html-editor/HtmlAssetSource";
import {
  buildHtmlRuntime,
  HtmlRuntimeClient,
} from "../html-editor/html-runtime";
import { previewHtmlTransition } from "./html-transition-preview";
export type HtmlLayerControl = {
  run: (
    operation: "activate" | "show" | "goto" | "out",
    step?: string,
  ) => Promise<void>;
};
export type HtmlLayerPlayback = {
  step: string;
  visible: boolean;
  busy: boolean;
};
type Prepared = {
  signature: string;
  dataSignature: string;
  client: HtmlRuntimeClient;
  fault: string;
  state: HtmlLayerPlayback;
  tail: Promise<void>;
  disposed: boolean;
};

/** Keep the document realm; serialized update/goto hooks preserve animation state. */
export function HtmlRuntimeLayer({
  input,
  onReady,
  label,
  error = "HTML 게시본 확인이 필요합니다.",
  active = true,
  onPrepared,
  onControl,
  onPlayback,
  transitions,
  serverNow,
}: {
  input: Pick<
    import("@webcg/contracts").HtmlPlayoutInput,
    "document" | "data" | "step"
  > | null;
  onReady: (ready: boolean, error?: string) => void;
  label: string;
  error?: string;
  active?: boolean;
  onPrepared?: (ready: boolean, error?: string, renderPixels?: number) => void;
  onControl?: (control: HtmlLayerControl | null) => void;
  onPlayback?: (state: HtmlLayerPlayback) => void;
  transitions?: PlayoutTransitions;
  serverNow?: () => number;
}) {
  useLocale();
  const fetchAsset = useHtmlAssets();
  const host = useRef<HTMLDivElement>(null);
  const latest = useRef({
    input,
    label,
    error,
    active,
    transitions,
    onReady,
    onPrepared,
    onControl,
    onPlayback,
    serverNow,
  });
  latest.current = {
    input,
    label,
    error,
    active,
    transitions,
    onReady,
    onPrepared,
    onControl,
    onPlayback,
    serverNow,
  };
  const signature = canonicalJson({
    document: input?.document,
    label,
    error,
  });
  const dataSignature = canonicalJson(input?.data);
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const step = input?.step;
  useEffect(() => {
    const { input, label, error } = latest.current;
    const node = host.current;
    if (!node) return;
    let cancelled = false;
    const abort = new AbortController();
    let runtime: Prepared | null = null;
    let client: HtmlRuntimeClient | null = null;
    let fault = "";
    latest.current.onReady(false);
    latest.current.onPrepared?.(false);
    setPrepared(null);
    const resize = () => {
      if (!client) return;
      const { width, height } = client.build.doc.layout.grid;
      const scale = Math.min(
        node.clientWidth / width,
        node.clientHeight / height,
      );
      client.frame.style.transformOrigin = "0 0";
      client.frame.style.transform = `translate(${(node.clientWidth - width * scale) / 2}px,${(node.clientHeight - height * scale) / 2}px) scale(${scale})`;
    };
    const observer = new ResizeObserver(resize);
    observer.observe(node);
    void (async () => {
      if (!input) throw Error(error);
      const build = await buildHtmlRuntime(input.document, {
        fetchAsset,
        signal: abort.signal,
      });
      if (cancelled) return;
      client = new HtmlRuntimeClient(build, (reason) => {
        fault = reason;
        if (runtime) runtime.fault = reason;
        if (!cancelled) {
          client?.frame.style.setProperty("visibility", "hidden");
          latest.current.onPrepared?.(false, reason);
          latest.current.onReady(false, reason);
        }
      });
      Object.assign(client.frame.style, {
        position: "absolute",
        top: "0",
        left: "0",
        border: "0",
        pointerEvents: "none",
        visibility: "hidden",
      });
      client.frame.title = label;
      client.frame.style.clipPath = `path('${build.targets.map((t) => `M${t.x} ${t.y}h${t.width}v${t.height}h-${t.width}Z`).join(" ")}')`;
      const state = await client.mount(node, input.data, {
        step: input.step,
        visible: false,
      });
      if (latest.current.serverNow) client.setClock(latest.current.serverNow());
      if (cancelled) return;
      if (fault) throw Error(fault);
      if (state.step !== input.step || state.visible)
        throw Error("HTML 시작 단계 준비를 다시 확인하세요.");
      resize();
      runtime = {
        signature,
        dataSignature: canonicalJson(input.data),
        client,
        fault,
        state: { ...state, busy: false },
        tail: Promise.resolve(),
        disposed: false,
      };
      setPrepared(runtime);
      latest.current.onPrepared?.(
        true,
        undefined,
        build.doc.layout.grid.width * build.doc.layout.grid.height,
      );
    })().catch((cause) => {
      if (!cancelled) {
        const reason =
          cause instanceof Error
            ? cause.message
            : "HTML PVW를 준비하지 못했습니다.";
        latest.current.onPrepared?.(false, reason);
        latest.current.onReady(false, reason);
      }
    });
    return () => {
      cancelled = true;
      if (runtime) runtime.disposed = true;
      abort.abort();
      observer.disconnect();
      client?.destroy();
    };
  }, [signature, fetchAsset]);

  function enqueue(
    runtime: Prepared,
    operation: "activate" | "show" | "goto" | "out",
    requestedStep?: string,
  ) {
    const requested = latest.current;
    requested.onReady(false);
    const task = runtime.tail
      .catch(() => {})
      .then(async () => {
        if (runtime.disposed) return;
        const desired = requested;
        if (operation === "activate" && !latest.current.active) return;
        const target =
          operation === "activate" ? desired.input?.step : requestedStep;
        const action =
          operation === "activate"
            ? runtime.state.visible
              ? "goto"
              : "show"
            : operation;
        runtime.state = { ...runtime.state, busy: true };
        desired.onPlayback?.(runtime.state);
        try {
          if (desired.serverNow) runtime.client.setClock(desired.serverNow());
          const nextDataSignature = canonicalJson(desired.input?.data);
          if (desired.input && runtime.dataSignature !== nextDataSignature) {
            const data = await runtime.client.prepareData(desired.input.data, {
              fetchAsset,
            });
            const updated = await runtime.client.command("update", { data });
            if (
              updated.step !== runtime.state.step ||
              updated.visible !== runtime.state.visible ||
              runtime.fault
            )
              throw Error(runtime.fault || "HTML 입력 갱신 상태를 확인하세요.");
            runtime.dataSignature = nextDataSignature;
          }
          if (
            operation === "activate" &&
            runtime.state.visible &&
            runtime.state.step === target
          ) {
            runtime.state = { ...runtime.state, busy: false };
            runtime.client.frame.style.visibility = "visible";
            latest.current.onPlayback?.(runtime.state);
            latest.current.onReady(
              runtime.dataSignature ===
                canonicalJson(latest.current.input?.data) &&
                runtime.state.step === latest.current.input?.step,
            );
            return;
          }
          const state =
            action === "goto"
              ? await runtime.client.command(
                  "goto",
                  target ? { step: target } : {},
                )
              : await previewHtmlTransition(
                  runtime.client,
                  latest.current.transitions?.[
                    action === "show" ? "in" : "out"
                  ],
                  action === "show" ? "in" : "out",
                  target ?? runtime.state.step,
                );
          if (runtime.disposed) return;
          if (runtime.fault) throw Error(runtime.fault);
          if (
            (target && state.step !== target) ||
            state.visible !== (action !== "out")
          )
            throw Error("HTML 미리보기 단계를 다시 확인하세요.");
          runtime.state = { ...state, busy: false };
          runtime.client.frame.style.visibility =
            state.visible && latest.current.active ? "visible" : "hidden";
          latest.current.onPlayback?.(runtime.state);
          latest.current.onReady(
            runtime.dataSignature ===
              canonicalJson(latest.current.input?.data) &&
              runtime.state.step === latest.current.input?.step,
          );
        } catch (cause) {
          if (runtime.disposed) return;
          const reason =
            cause instanceof Error
              ? cause.message
              : "HTML 미리보기 실행을 다시 확인하세요.";
          runtime.state = { ...runtime.state, busy: false };
          runtime.client.frame.style.visibility = "hidden";
          latest.current.onPlayback?.(runtime.state);
          latest.current.onPrepared?.(false, reason);
          latest.current.onReady(false, reason);
          throw cause;
        }
      });
    runtime.tail = task;
    return task;
  }
  const run = useRef(enqueue);
  run.current = enqueue;
  useEffect(() => {
    void step;
    void dataSignature;
    if (!prepared || prepared.signature !== signature) return;
    if (!active) {
      prepared.client.frame.style.visibility = "hidden";
      return;
    }
    void run.current(prepared, "activate").catch(() => {});
  }, [prepared, signature, dataSignature, active, step]);
  useEffect(() => {
    if (!prepared || prepared.signature !== signature) return;
    onControl?.({
      run: (operation, step) => run.current(prepared, operation, step),
    });
    return () => onControl?.(null);
  }, [prepared, signature, onControl]);
  return (
    <div
      ref={host}
      style={{ position: "absolute", inset: 0, overflow: "hidden" }}
    />
  );
}

/** Personal PVW never sends an output command. */
export function HtmlPreviewLayer({
  item,
  publication,
  onReady,
  active,
  onPrepared,
  onControl,
  onPlayback,
  transitions,
  serverNow,
}: {
  item: HtmlCuesheetUsage;
  publication?: HtmlGraphicPublication;
  onReady: (ready: boolean, error?: string) => void;
  active?: boolean;
  onPrepared?: (ready: boolean, error?: string, renderPixels?: number) => void;
  onControl?: (control: HtmlLayerControl | null) => void;
  onPlayback?: (state: HtmlLayerPlayback) => void;
  transitions?: PlayoutTransitions;
  serverNow?: () => number;
}) {
  useLocale();
  let input: Parameters<typeof HtmlRuntimeLayer>[0]["input"] = null;
  let error = "HTML 게시본 확인이 필요합니다.";
  try {
    if (publication) {
      const resolved = resolveHtmlCuesheetUsage(publication, item);
      input = {
        document: resolved.document,
        data: resolved.values,
        step: resolved.step,
      };
    }
  } catch (cause) {
    error =
      cause instanceof Error ? cause.message : "HTML 게시본을 확인하세요.";
  }
  return (
    <HtmlRuntimeLayer
      input={input}
      serverNow={serverNow}
      transitions={transitions}
      label={tr("프로젝트 HTML PVW")}
      error={error}
      onReady={onReady}
      onPrepared={onPrepared}
      active={active}
      onControl={onControl}
      onPlayback={onPlayback}
    />
  );
}
