import { isHtmlImageValue } from "@webcg/contracts";
import { useEffect, useMemo, useRef, useState } from "react";
import previewFont from "../../../../../packages/scene/src/html-assets/SUIT-Regular.woff2?inline";
import { tr, useLocale } from "../../i18n";
import { useHtmlAssets } from "./HtmlAssetSource";
import { type HtmlDocument, htmlTargets } from "./html-graphic-document";
import {
  buildHtmlRuntime,
  type HtmlRuntimeBuild,
  resolveHtmlImage,
} from "./html-runtime";

// History comparison is deliberately static; only HtmlRuntimePreview executes JS.
export function staticHtml(
  doc: HtmlDocument,
  step: string,
  fonts: HtmlRuntimeBuild["fontFaces"] = [],
) {
  const parsed = new DOMParser().parseFromString(doc.html, "text/html");
  for (const node of parsed.querySelectorAll(
    "script, iframe, object, embed, link, meta, base, form, input, button, textarea, select, video, audio, foreignObject",
  ))
    node.remove();
  for (const node of parsed.querySelectorAll("*")) {
    for (const attr of [...node.attributes]) {
      if (
        /^on/i.test(attr.name) ||
        [
          "srcdoc",
          "href",
          "xlink:href",
          "srcset",
          "action",
          "formaction",
          "target",
        ].includes(attr.name)
      )
        node.removeAttribute(attr.name);
      if (attr.name === "src" && !/^data:image\//i.test(attr.value))
        node.removeAttribute(attr.name);
    }
    const field = node.getAttribute("data-field");
    if (field && Object.hasOwn(doc.values, field)) {
      if (node.tagName === "IMG") {
        const value = String(doc.values[field] ?? "");
        if (/^data:image\//i.test(value)) node.setAttribute("src", value);
        else node.removeAttribute("src");
      } else node.textContent = String(doc.values[field] ?? "");
    }
    const id = node.getAttribute("data-step");
    if (id && id !== step)
      node.setAttribute("style", "display:none !important");
  }
  const defaultFont = doc.fonts?.find((f) => f.family === doc.defaultFont);
  const faceCss = fonts
    .map(
      (f) =>
        `@font-face{font-family:'${f.family}';src:url('${f.source}');font-weight:${f.weight};font-style:${f.style};font-display:block}`,
    )
    .join("\n");
  // Runtime mounts a full-size body in a shadow root. The script-free iframe
  // uses its document root as that host, including variables and inherited styles.
  const css = doc.css
    .replace(/:host\(/g, ":root:is(")
    .replace(/:host\b(?!-)/g, ":root")
    .replace(/<\/style/gi, "<\\/style");
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><style>html { container-type: size; width: 100%; height: 100%; } ${faceCss}\n@font-face { font-family: 'WebCG Preview'; src: url('${previewFont}') format('woff2'); font-display: block; } html { font-family: '${doc.defaultFont ?? "WebCG Preview"}', sans-serif; font-weight:${defaultFont?.font.weight ?? 400}; font-style:${defaultFont?.font.style ?? "normal"}; } body { margin: 0; width: 100%; height: 100%; font-family: inherit; }\n${css}\n[hidden] { display: none !important; }</style></head><body>${parsed.body.innerHTML}</body></html>`;
}

export function HtmlGraphicPreview({
  doc,
  step,
  focused = false,
  visible = true,
  guides = true,
  label = tr("HTML 그래픽 미리보기"),
  compact = false,
}: {
  doc: HtmlDocument;
  step: string;
  focused?: boolean;
  visible?: boolean;
  guides?: boolean;
  label?: string;
  compact?: boolean;
}) {
  useLocale();
  const fetchAsset = useHtmlAssets();
  const ref = useRef<HTMLElement>(null);
  const assetKey = JSON.stringify(doc);
  const needsAssets =
    !!doc.fonts?.length || Object.values(doc.values).some(isHtmlImageValue);
  const [prepared, setPrepared] = useState<{
    key: string;
    fetchAsset: typeof fetchAsset;
    document?: HtmlDocument;
    fonts?: HtmlRuntimeBuild["fontFaces"];
    error?: string;
  }>({ key: "", fetchAsset });
  // Values are compared by serialization because list adapters recreate equivalent documents.
  // biome-ignore lint/correctness/useExhaustiveDependencies: assetKey includes the complete document.
  useEffect(() => {
    if (!needsAssets || !visible) return;
    const stop = new AbortController();
    void (async () => {
      const build = await buildHtmlRuntime(doc, {
        fetchAsset,
        signal: stop.signal,
      });
      const resolved = structuredClone(doc);
      for (const [key, value] of Object.entries(resolved.values))
        if (isHtmlImageValue(value))
          resolved.values[key] = await resolveHtmlImage(
            value,
            fetchAsset,
            stop.signal,
          );
      if (!stop.signal.aborted)
        setPrepared({
          key: assetKey,
          fetchAsset,
          document: resolved,
          fonts: build.fontFaces,
        });
    })().catch((cause) => {
      if (!stop.signal.aborted)
        setPrepared({
          key: assetKey,
          fetchAsset,
          error:
            cause instanceof Error
              ? cause.message
              : "미리보기 자산을 준비하지 못했습니다.",
        });
    });
    return () => stop.abort();
  }, [assetKey, needsAssets, visible, fetchAsset]);
  const current =
    prepared.key === assetKey && prepared.fetchAsset === fetchAsset;
  const previewDoc = needsAssets
    ? current
      ? prepared.document
      : undefined
    : doc;

  const [size, setSize] = useState({ width: 640, height: 360 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry)
        setSize({
          width: entry.contentRect.width,
          height: entry.contentRect.height,
        });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const targets = htmlTargets(doc.layout);
  const first = targets[0];
  const bounds =
    focused && first
      ? {
          x: Math.min(...targets.map((t) => t.x)),
          y: Math.min(...targets.map((t) => t.y)),
          right: Math.max(...targets.map((t) => t.x + t.width)),
          bottom: Math.max(...targets.map((t) => t.y + t.height)),
        }
      : {
          x: 0,
          y: 0,
          right: doc.layout.grid.width,
          bottom: doc.layout.grid.height,
        };
  const width = bounds.right - bounds.x,
    height = bounds.bottom - bounds.y;
  const padding = compact ? 0 : 32;
  const scale = Math.max(
    0.01,
    Math.min((size.width - padding) / width, (size.height - padding) / height),
  );
  const src = useMemo(
    () => (previewDoc ? staticHtml(previewDoc, step, prepared.fonts) : ""),
    [previewDoc, step, prepared.fonts],
  );
  return (
    <section
      className={`hg-viewport ${compact ? "hg-compact" : ""}`}
      ref={ref}
      aria-label={label}
    >
      <div
        className="hg-stage"
        data-output-width={width}
        data-output-height={height}
        style={{ width: width * scale, height: height * scale }}
      >
        {targets.map((t) => (
          <div
            key={t.id}
            className={`hg-target ${guides && !compact ? "hg-guided" : ""}`}
            data-target={t.id}
            style={{
              left: (t.x - bounds.x) * scale,
              top: (t.y - bounds.y) * scale,
              width: t.width * scale,
              height: t.height * scale,
            }}
          >
            {doc.html && visible && previewDoc && (
              <iframe
                className="hg-target-frame"
                title={`${label} · ${t.label}`}
                sandbox=""
                referrerPolicy="no-referrer"
                srcDoc={src}
                tabIndex={-1}
                style={{
                  width: t.width,
                  height: t.height,
                  transform: `scale(${scale})`,
                }}
              />
            )}
            {guides && !compact && (
              <span className="hg-target-label">{t.label}</span>
            )}
          </div>
        ))}
        {needsAssets && visible && !previewDoc && (
          <span
            className="hg-stage-empty"
            role={current && prepared.error ? "alert" : "status"}
          >
            {current && prepared.error
              ? prepared.error
              : tr("미리보기 자산 준비 중…")}
          </span>
        )}
        {!doc.html && (
          <span className="hg-stage-empty">
            {tr("이 공간에 그래픽을 만들어 보세요")}
          </span>
        )}
        {!visible && doc.html && (
          <span className="hg-stage-empty">{tr("퇴장 상태 예시")}</span>
        )}
      </div>
      {!compact && (
        <span className="hg-preview-note">
          {tr(
            "{{value0}} × {{value1}} ·{{value2}}{{value3}}% · 정적 미리보기",
            {
              value0: doc.layout.grid.width,
              value1: doc.layout.grid.height,
              value2: " ",
              value3: Math.round(scale * 100),
            },
          )}
        </span>
      )}
    </section>
  );
}
