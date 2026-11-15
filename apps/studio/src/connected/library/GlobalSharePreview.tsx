import {
  catalogResourceSchema,
  type FieldValue,
  type globalShareDetailSchema,
  parseRenderInput,
  RUNTIME_VERSION,
  sceneDocumentSchema,
} from "@webcg/contracts";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { GridPreview } from "../../features/grid/GridPreview";
import { HtmlAssetFetcherProvider } from "../../features/html-editor/HtmlAssetSource";
import { HtmlGraphicPreview } from "../../features/html-editor/HtmlGraphicPreview";
import { createHtmlDocument } from "../../features/html-editor/html-graphic-document";
import { tr, useLocale } from "../../i18n";
import { messageFor } from "../../services/api";
import { CompositionRenderer } from "../../services/CompositionRenderer";
import { useWorkspaceApi } from "../context";
import { workbenchGrid } from "../graphic-editor/graphic-workbench-resources";

export function GlobalSharePreview({
  detail,
}: {
  detail: ReturnType<typeof globalShareDetailSchema.parse>;
}) {
  useLocale();
  const api = useWorkspaceApi(),
    auth = useSyncExternalStore(api.session.subscribe, api.session.snapshot);
  const [source, setSource] = useState(""),
    [error, setError] = useState(""),
    [ready, setReady] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const transport = useMemo(() => {
    const stop = new AbortController();
    const paths = new Map(
      detail.files.map((f) => [
        new URL(api.base + f.url, location.origin).href,
        f.url,
      ]),
    );
    const fetchAsset = async (url: string, init: { signal: AbortSignal }) => {
      const path = paths.get(new URL(url, location.origin).href);
      if (
        !path ||
        stop.signal.aborted ||
        api.session.snapshot() !== auth ||
        !api.allowed("asset.use")
      )
        throw Error("공유 자산 접근을 다시 확인하세요.");
      return api.request<Response>(
        path,
        { signal: AbortSignal.any([stop.signal, init.signal]) },
        async (r) => r,
      );
    };
    return { stop, fetchAsset };
  }, [api, auth, detail]);
  useEffect(() => () => transport.stop.abort(), [transport]);
  useEffect(() => {
    setSource("");
    setError("");
    setReady(false);
    const stop = new AbortController();
    let objectUrl = "",
      face: FontFace | undefined;
    let renderer: CompositionRenderer | undefined;
    const run = async () => {
      if (detail.kind === "image" || detail.kind === "font") {
        const file = detail.files[0];
        if (!file) throw Error("공유 파일을 확인하세요.");
        const response = await transport.fetchAsset(api.base + file.url, {
          signal: stop.signal,
        });
        const bytes = await response.arrayBuffer();
        const digest = Array.from(
          new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
          (b) => b.toString(16).padStart(2, "0"),
        ).join("");
        if (digest !== file.sha256 || bytes.byteLength !== file.byteLength)
          throw Error("공유 파일을 확인하세요.");
        if (stop.signal.aborted) return;
        if (detail.kind === "image") {
          objectUrl = URL.createObjectURL(
            new Blob([bytes], { type: "image/png" }),
          );
          setSource(objectUrl);
        } else {
          face = new FontFace(`global-${detail.id}`, bytes);
          await face.load();
          if (stop.signal.aborted) return;
          document.fonts.add(face);
          setSource(face.family);
        }
        setReady(true);
      } else if (detail.kind === "graphic") {
        const scene = sceneDocumentSchema.parse(
          (detail.payload as { scene: unknown }).scene,
        );
        const values: Record<string, FieldValue> = Object.fromEntries(
          scene.fields.flatMap((f) =>
            f.required && f.type === "string" ? [[f.id, f.label]] : [],
          ),
        );
        const input = parseRenderInput({
          document: scene,
          data: { revision: 1, values },
          output: {
            width: scene.width,
            height: scene.height,
            imageQuality: "allow-upscale",
          },
          runtimeVersion: RUNTIME_VERSION,
          timeMs: 0,
        });
        if (!canvas.current) return;
        renderer = new CompositionRenderer(
          canvas.current,
          (state) => {
            if (!stop.signal.aborted) {
              setReady(state.status === "ready");
              if (state.status === "error")
                setError(state.reason ?? "공유본을 그리지 못했습니다.");
            }
          },
          { fetchAsset: transport.fetchAsset, playing: false },
        );
        renderer.update([{ id: "global", input }], ["global"], {
          width: 480,
          height: 270,
          dpr: 1,
        });
      } else setReady(true);
    };
    void run().catch((e) => {
      if (!stop.signal.aborted) setError(messageFor(e));
    });
    return () => {
      stop.abort();
      renderer?.dispose();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      if (face) document.fonts.delete(face);
    };
  }, [api, detail, transport]);
  let content: React.ReactNode = null;
  if (detail.kind === "grid") {
    const value = catalogResourceSchema.parse(detail.payload);
    const { grid } = workbenchGrid(
      {
        id: detail.id,
        workspaceId: api.workspace,
        revision: detail.sourceRevision,
        value,
        access: { scope: "workspace", ownerActorId: null },
        updatedAt: new Date(0).toISOString(),
      },
      { workspaceId: api.workspace, ownerId: api.owner },
    );
    content = <GridPreview grid={grid} title={detail.title} />;
  } else if (detail.kind === "html") {
    const value = catalogResourceSchema.parse(detail.payload);
    if (value.kind === "html") {
      const doc = value.document ?? {
        ...createHtmlDocument(),
        html: value.html,
        css: "",
        js: "",
        fields: [],
        values: {},
      };
      content = (
        <HtmlAssetFetcherProvider value={transport.fetchAsset}>
          <HtmlGraphicPreview
            doc={doc}
            step={doc.steps[0]?.id ?? ""}
            label={tr("전체 공유 HTML 미리보기")}
          />
        </HtmlAssetFetcherProvider>
      );
    }
  } else if (detail.kind === "graphic")
    content = (
      <canvas ref={canvas} aria-label={tr("전체 공유 방송 그래픽 미리보기")} />
    );
  else if (detail.kind === "image" && source)
    content = <img src={source} alt={detail.title} />;
  else if (detail.kind === "font" && source)
    content = (
      <p style={{ fontFamily: source, fontSize: 28, padding: 20 }}>
        {tr("방송을 만드는 글자")}
        <br />
        {tr("가나다 ABC 0123")}
      </p>
    );
  return (
    <>
      <div className="global-share-preview" data-ready={ready}>
        {content}
      </div>
      {!ready && !error && (
        <p role="status">{tr("공유본 미리보기 준비 중…")}</p>
      )}
      {error && <p role="alert">{tr(error)}</p>}
      {detail.kind === "graphic" && (
        <p>
          {tr(
            "필수 문자 입력은 필드 이름으로 표시합니다. 원본 편집 기록과 개인 원본 파일은 제공하지 않습니다.",
          )}
        </p>
      )}
    </>
  );
}
