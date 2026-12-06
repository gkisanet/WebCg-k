import { type RefObject, useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { tr, useLocale } from "../../i18n";
import { ReferenceMediaLayer } from "../preview-backdrop/ReferenceBackdropControls";
import type { ReferenceBackdropState } from "../preview-backdrop/useReferenceBackdropMedia";
import { useHtmlAssets } from "./HtmlAssetSource";
import {
  HtmlPreviewBackdrop,
  type HtmlPreviewBackground,
} from "./HtmlPreviewBackdrop";
import {
  type HtmlDocument,
  type HtmlValue,
  htmlTargets,
} from "./html-graphic-document";
import {
  buildHtmlRuntime,
  HtmlRuntimeClient,
  type HtmlRuntimeOperation,
  type HtmlRuntimeState,
  htmlBuildSignature,
} from "./html-runtime";

export type HtmlPreviewStatus = HtmlRuntimeState & {
  phase: "empty" | "loading" | "ready" | "error";
  busy: boolean;
  error: string;
  instance: string;
  build: string;
  operation: string;
  outdated: boolean;
};
export type HtmlPreviewControl = {
  run: (operation: HtmlRuntimeOperation, payload?: unknown) => void;
  restart: () => void;
};
export const initialHtmlPreview: HtmlPreviewStatus = {
  phase: "empty",
  busy: false,
  error: "",
  instance: "",
  build: "",
  operation: "",
  step: "intro",
  visible: true,
  outdated: false,
};

export function HtmlRuntimePreview({
  doc,
  data,
  focused,
  guides,
  control,
  onStatus,
  caption = tr("개인 실행"),
  interactive = false,
  background,
  referenceMedia,
  initialDisplay = "settled",
}: {
  doc: HtmlDocument;
  data: Record<string, HtmlValue>;
  focused: boolean;
  guides: boolean;
  control: RefObject<HtmlPreviewControl | null>;
  onStatus: (status: HtmlPreviewStatus) => void;
  caption?: string;
  interactive?: boolean;
  background?: HtmlPreviewBackground;
  referenceMedia?: ReferenceBackdropState | null;
  initialDisplay?: "animated" | "settled";
}) {
  useLocale();
  const fetchAsset = useHtmlAssets();
  const viewport = useRef<HTMLElement>(null),
    layer = useRef<HTMLDivElement>(null);
  const active = useRef<HtmlRuntimeClient | null>(null),
    candidate = useRef<HtmlRuntimeClient | null>(null);
  const generation = useRef(0),
    commandGeneration = useRef(0);
  const status = useRef<HtmlPreviewStatus>(initialHtmlPreview);
  const latest = useRef({ doc, data, onStatus });
  latest.current = { doc, data, onStatus };
  const [shownDoc, setShownDoc] = useState(doc);
  const [restart, setRestart] = useState(0);
  const [size, setSize] = useState({ width: 640, height: 360 });
  const [displayStatus, setDisplayStatus] = useState(initialHtmlPreview);
  const signature = htmlBuildSignature(doc),
    dataKey = JSON.stringify(data);
  const notify = (patch: Partial<HtmlPreviewStatus>) => {
    status.current = { ...status.current, ...patch };
    setDisplayStatus(status.current);
    latest.current.onStatus(status.current);
  };
  const notifyRef = useRef(notify);
  notifyRef.current = notify;
  useEffect(() => {
    const node = viewport.current;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry)
        setSize({
          width: entry.contentRect.width,
          height: entry.contentRect.height,
        });
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: rebuild only on executable content or an explicit restart; defaults use update below.
  useEffect(() => {
    const token = ++generation.current;
    candidate.current?.destroy();
    candidate.current = null;
    let cancelled = false;
    const abort = new AbortController();
    const currentDoc = latest.current.doc;
    if (!currentDoc.html.trim()) {
      active.current?.destroy();
      active.current = null;
      setShownDoc(currentDoc);
      notifyRef.current(initialHtmlPreview);
      return;
    }
    notifyRef.current({
      phase: "loading",
      busy: true,
      error: "",
      operation: "prepare",
      outdated: !!active.current,
    });
    void (async () => {
      let client: HtmlRuntimeClient | null = null,
        fault = "";
      try {
        const build = await buildHtmlRuntime(currentDoc, {
          fetchAsset,
          signal: abort.signal,
        });
        if (cancelled || token !== generation.current || !layer.current) return;
        client = new HtmlRuntimeClient(build, (message) => {
          fault = message;
          if (active.current === client && !cancelled)
            notifyRef.current({ phase: "error", busy: false, error: message });
        });
        candidate.current = client;
        // Keep the candidate transparent while its hooks finish. Some browsers
        // suspend WAAPI in visibility:hidden iframes, leaving show() pending.
        client.frame.style.visibility = "visible";
        client.frame.style.opacity = "0";
        client.frame.style.pointerEvents = "none";
        client.frame.setAttribute("aria-hidden", "true");
        client.frame.inert = true;
        client.frame.style.clipPath = `path('${build.targets.map((t) => `M${t.x} ${t.y}h${t.width}v${t.height}h-${t.width}Z`).join(" ")}')`;
        const state = {
          step: build.doc.steps.some((s) => s.id === status.current.step)
            ? status.current.step
            : (build.doc.steps[0]?.id ?? "intro"),
          visible: status.current.visible,
        };
        const settleInitially =
          initialDisplay === "settled" &&
          !!build.doc.playoutMotion &&
          state.visible;
        let appliedData = latest.current.data;
        // Own-motion previews can settle without IN. Other imported modules
        // still run show(), so their transparent frame must remain renderable.
        let result = await client.mount(
          layer.current,
          appliedData,
          settleInitially ? { ...state, visible: false } : state,
        );
        if (settleInitially) {
          if (cancelled || token !== generation.current) {
            client.destroy();
            return;
          }
          result = await client.command("settle", { step: state.step });
        }
        if (cancelled || token !== generation.current) {
          client.destroy();
          return;
        }
        while (
          !cancelled &&
          token === generation.current &&
          JSON.stringify(appliedData) !== JSON.stringify(latest.current.data)
        ) {
          appliedData = latest.current.data;
          result = await client.command("update", { data: appliedData });
        }
        if (fault) throw new Error(fault);
        if (cancelled || token !== generation.current) {
          client.destroy();
          return;
        }
        const old = active.current;
        if (old) {
          old.frame.style.visibility = "hidden";
          void old.dispose();
        }
        active.current = client;
        candidate.current = null;
        commandGeneration.current++;
        client.frame.style.visibility = result.visible ? "visible" : "hidden";
        client.frame.style.opacity = "1";
        client.frame.style.removeProperty("pointer-events");
        client.frame.removeAttribute("aria-hidden");
        client.frame.inert = false;
        client.frame.dataset.active = "true";
        if (old) delete old.frame.dataset.active;
        setShownDoc(build.doc);
        notifyRef.current({
          ...result,
          phase: "ready",
          busy: false,
          error: "",
          instance: client.instance,
          build: build.id,
          operation: "prepare 완료",
          outdated: false,
        });
      } catch (error) {
        client?.destroy();
        if (cancelled || token !== generation.current) return;
        candidate.current = null;
        notifyRef.current({
          phase: "error",
          busy: false,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    })();
    return () => {
      cancelled = true;
      abort.abort();
      candidate.current?.destroy();
      candidate.current = null;
    };
  }, [signature, restart, fetchAsset, initialDisplay]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: compare serialized data, not a fresh form object on every parent render.
  useEffect(() => {
    let live = true;
    const client = active.current;
    if (
      !client ||
      client.build.signature !== htmlBuildSignature(latest.current.doc)
    )
      return;
    const token = ++commandGeneration.current;
    notifyRef.current({ busy: true, operation: "update" });
    void client
      .command("update", { data: latest.current.data })
      .then((result) => {
        if (
          live &&
          client === active.current &&
          token === commandGeneration.current
        )
          notifyRef.current({
            ...result,
            busy: false,
            error: "",
            phase: "ready",
            operation: "update 완료",
          });
      })
      .catch((error) => {
        if (
          live &&
          client === active.current &&
          token === commandGeneration.current
        )
          notifyRef.current({
            busy: false,
            phase: "error",
            error: error.message,
          });
      });
    return () => {
      live = false;
    };
  }, [dataKey]);

  useEffect(() => {
    control.current = {
      restart: () => {
        // Explicit recovery always disposes the old realm, including stuck hooks.
        active.current?.destroy();
        active.current = null;
        notifyRef.current({ ...initialHtmlPreview, phase: "loading" });
        setRestart((value) => value + 1);
      },
      run: (operation, payload = {}) => {
        const client = active.current;
        if (!client) return;
        const token = ++commandGeneration.current;
        if (operation === "cut") client.frame.style.visibility = "hidden";
        if (["show", "goto", "settle"].includes(operation))
          client.frame.style.visibility = "visible";
        notifyRef.current({
          busy: true,
          operation,
          ...(operation === "cut" ? { visible: false } : {}),
        });
        void client
          .command(operation, payload)
          .then((result) => {
            if (
              client !== active.current ||
              token !== commandGeneration.current
            )
              return;
            client.frame.style.visibility = result.visible
              ? "visible"
              : "hidden";
            if (operation === "dispose") {
              client.destroy();
              active.current = null;
              notifyRef.current({
                ...initialHtmlPreview,
                visible: false,
                operation: "dispose 완료",
              });
              return;
            }
            notifyRef.current({
              ...result,
              phase: "ready",
              busy: false,
              error: "",
              operation: `${operation} 완료`,
            });
          })
          .catch((error) => {
            if (operation === "dispose" && client === active.current) {
              client.destroy();
              active.current = null;
              notifyRef.current({
                ...initialHtmlPreview,
                phase: "error",
                visible: false,
                error:
                  "정리 응답이 없어 강제 폐기했습니다. 미리보기 재시작으로 다시 실행하세요.",
                operation: "dispose 강제 폐기",
              });
              return;
            }
            if (
              client === active.current &&
              token === commandGeneration.current
            )
              notifyRef.current({
                busy: false,
                phase: "error",
                error: error.message,
              });
          });
      },
    };
    return () => {
      control.current = null;
      active.current?.destroy();
      candidate.current?.destroy();
      active.current = null;
      candidate.current = null;
    };
  }, [control]);

  const targets = htmlTargets(shownDoc.layout);
  const bounds =
    focused && targets.length
      ? {
          x: Math.min(...targets.map((t) => t.x)),
          y: Math.min(...targets.map((t) => t.y)),
          right: Math.max(...targets.map((t) => t.x + t.width)),
          bottom: Math.max(...targets.map((t) => t.y + t.height)),
        }
      : {
          x: 0,
          y: 0,
          right: shownDoc.layout.grid.width,
          bottom: shownDoc.layout.grid.height,
        };
  const width = bounds.right - bounds.x,
    height = bounds.bottom - bounds.y;
  const scale = Math.max(
    0.01,
    Math.min((size.width - 32) / width, (size.height - 32) / height),
  );
  return (
    <section
      ref={viewport}
      className="hg-viewport"
      aria-label={tr("HTML 그래픽 미리보기")}
      data-phase={displayStatus.phase}
      data-instance={displayStatus.instance}
    >
      <div
        className="hg-stage"
        data-output-width={width}
        data-output-height={height}
        style={{ width: width * scale, height: height * scale }}
      >
        {referenceMedia && referenceMedia.kind !== "none" ? (
          <ReferenceMediaLayer
            state={referenceMedia}
            className="hg-reference-media"
            alt={tr("참고 카메라 화면")}
          />
        ) : (
          background && <HtmlPreviewBackdrop kind={background} />
        )}
        <div
          ref={layer}
          className="hg-runtime-layer"
          data-interactive={interactive || undefined}
          style={{
            left: -bounds.x * scale,
            top: -bounds.y * scale,
            transform: `scale(${scale})`,
            width: shownDoc.layout.grid.width,
            height: shownDoc.layout.grid.height,
          }}
        />
        {displayStatus.phase === "loading" && !displayStatus.instance && (
          <div className="hg-runtime-placeholder" role="status">
            {tr("그래픽을 준비하고 있습니다…")}
          </div>
        )}
        {displayStatus.phase === "error" && !displayStatus.instance && (
          <div
            className="hg-runtime-placeholder hg-runtime-placeholder-error"
            role="alert"
          >
            <strong>{tr("그래픽을 표시하지 못했습니다.")}</strong>
            <span>{displayStatus.error}</span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => control.current?.restart()}
            >
              {tr("다시 불러오기")}
            </Button>
          </div>
        )}
        {guides &&
          targets.map((t) => (
            <div
              key={t.id}
              className="hg-target hg-guided hg-runtime-guide"
              data-target={t.id}
              style={{
                left: (t.x - bounds.x) * scale,
                top: (t.y - bounds.y) * scale,
                width: t.width * scale,
                height: t.height * scale,
              }}
            >
              <span className="hg-target-label">{t.label}</span>
            </div>
          ))}
        {(!doc.html || !displayStatus.visible) && (
          <span className="hg-stage-empty">
            {doc.html
              ? displayStatus.instance
                ? tr("퇴장")
                : tr("실행 종료 · 미리보기 재시작으로 다시 실행")
              : tr("이 공간에 그래픽을 만들어 보세요")}
          </span>
        )}
      </div>
      <span className="hg-preview-note">
        {shownDoc.layout.grid.width} × {shownDoc.layout.grid.height} ·{" "}
        {Math.round(scale * 100)}% ·{" "}
        {displayStatus.outdated
          ? tr("이전 빌드 · 새 코드 준비 필요")
          : displayStatus.phase === "loading"
            ? tr("실행 준비 중")
            : displayStatus.phase === "error"
              ? displayStatus.instance
                ? tr("이전 빌드 · 오류 확인 필요")
                : tr("실행 실패")
              : caption}
      </span>
    </section>
  );
}
