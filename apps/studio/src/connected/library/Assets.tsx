import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import {
  ArrowUpRight,
  ChevronRight,
  Download,
  LayoutGrid,
  List,
  MessageSquare,
} from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import {
  ImageAssetEditDialogSurface,
  type ImageInfoDraft,
} from "../../features/assets/ImageAssetEditDialogSurface";
import { ImageAssetDetails } from "../../features/assets/ImageAssetToolsSurface";
import {
  ImageUploadDialogSurface,
  type ImageUploadDraft,
} from "../../features/assets/ImageUploadDialogSurface";
import {
  type ImageAssetData,
  imageBytes,
} from "../../features/assets/image-quality";
import {
  GraphicImagePreview,
  GraphicImageSourceProvider,
  useGraphicImageSource,
} from "../../features/graphic-editor/GraphicImageSource";
import { graphicImageAssetPath } from "../../features/graphic-editor/graphic-image-source";
import { tr, useLocale } from "../../i18n";
import type { Item } from "../../model";
import { messageFor, type Program, type StoredAsset } from "../../services/api";
import { useWorkspaceApi } from "../context";
import { connectedSearchParams } from "../shell/route-search";
import { GlobalShareControl } from "./GlobalSharing";
import { useGlobalShareStatus } from "./global-share-status";
import { LibraryDetail } from "./LibrarySurface";
import { libraryPages } from "./library-api";
import {
  ArchiveNavigation,
  ResourceArchiveAction,
} from "./ResourceArchiveAction";
import { ResourceProvenance } from "./ResourceProvenance";
import { ResourceTable } from "./ResourceTable";

type ImageAsset = Extract<StoredAsset, { kind: "image" }>;
export function Assets() {
  useLocale();
  const api = useWorkspaceApi();
  const globallyShared = useGlobalShareStatus("image");
  const scopeFor = (asset: ImageAsset) =>
    globallyShared(asset.id, asset.revision)
      ? "global"
      : (asset.metadata?.scope ?? asset.access.scope);
  useSyncExternalStore(api.session.subscribe, api.session.snapshot);
  const navigate = useNavigate();
  const params = connectedSearchParams(
    useLocation({ select: (l) => l.searchStr }),
  );
  const selectedId = params.get("item");
  const [items, setItems] = useState<ImageAsset[]>([]),
    [programs, setPrograms] = useState<Program[]>([]);
  const [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState(""),
    [program, setProgram] = useState("all"),
    [scope, setScope] = useState("all"),
    [view, setView] = useState<"grid" | "list">("grid");
  const uploads = useRef(new Map<string, string>());
  useEffect(() => {
    void attempt;
    const abort = new AbortController();
    setLoading(true);
    setError("");
    setItems([]);
    void Promise.all([
      libraryPages<StoredAsset>(
        api,
        "/assets?kind=image&scope=all",
        abort.signal,
        100,
      ),
      libraryPages<Program>(api, "/programs", abort.signal, 100),
    ])
      .then(([assets, p]) => {
        const actual = assets.map((a) => {
          const checked = api.asset(a);
          if (checked.kind !== "image") throw new Error("invalid_response");
          graphicImageAssetPath(
            checked.descriptor.url,
            api.base,
            location.origin,
          );
          return checked;
        });
        if (!abort.signal.aborted) {
          setItems(actual);
          setPrograms(p);
        }
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(messageFor(e));
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [api, attempt]);
  const select = (id?: string) => {
    const search = Object.fromEntries(params);
    if (id) search.item = id;
    else delete search.item;
    void navigate({
      to: "/assets",
      search: { ...search, workspace: api.workspace },
      resetScroll: false,
    });
  };
  const upload = async (draft: Readonly<ImageUploadDraft>) => {
    if (!draft.file || !api.allowed("asset.upload"))
      throw new Error("이미지 업로드 권한을 확인하세요.");
    const p = programs.find((p) => p.title === draft.program);
    const digest = await crypto.subtle.digest(
      "SHA-256",
      await draft.file.arrayBuffer(),
    );
    const contentHash = Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    const signature = JSON.stringify([
      contentHash,
      draft.file.name,
      draft.file.size,
      draft.file.lastModified,
      draft.title,
      draft.scope,
      draft.description,
      p?.id,
    ]);
    const key = uploads.current.get(signature) ?? crypto.randomUUID();
    uploads.current.set(signature, key);
    const q = new URLSearchParams({
      name: draft.title.trim(),
      fileName: draft.file.name,
      scope: draft.scope,
      description: draft.description,
    });
    if (p) q.set("programId", p.id);
    try {
      const record = api.asset(
        await api.request<StoredAsset>(`/assets/images?${q}`, {
          method: "POST",
          body: draft.file,
          headers: {
            "Content-Type": draft.image?.mime ?? draft.file.type,
            "Idempotency-Key": key,
          },
        }),
      );
      if (record.kind !== "image") throw new Error("invalid_response");
      setItems((old) => [record, ...old.filter((a) => a.id !== record.id)]);
      select(record.id);
    } catch (e) {
      throw new Error(messageFor(e));
    }
  };
  const selected = items.find((a) => a.id === selectedId);
  const rows = items.filter(
    (a) =>
      (a.metadata?.title ?? a.name)
        .toLowerCase()
        .includes(query.trim().toLowerCase()) &&
      (program === "all" || a.metadata?.programId === program) &&
      (scope === "all" || scopeFor(a) === scope),
  );
  return (
    <GraphicImageSourceProvider api={api}>
      <section className="page">
        <div className="page-heading">
          <div>
            <div className="eyebrow">{tr("라이브러리")}</div>
            <h1>
              {tr("이미지·자산 ")}
              <span className="title-count">{items.length}</span>
            </h1>
            <p>{tr("원본 이미지와 공유 범위를 확인하고 제작에 사용합니다.")}</p>
          </div>
          <ImageUploadDialogSurface
            connected
            draftKey={`${api.owner}:${api.workspace}:image`}
            canUpload={api.allowed("asset.upload")}
            programs={programs}
            onUpload={upload}
          />
        </div>
        <ArchiveNavigation
          kind="image"
          changed={() => setAttempt((a) => a + 1)}
        />
        <div className="collection-toolbar">
          <Input
            aria-label={tr("이미지 검색")}
            placeholder={tr("이미지 검색")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <select
            aria-label={tr("프로그램 필터")}
            value={program}
            onChange={(e) => setProgram(e.target.value)}
          >
            <option value="all">{tr("모든 프로그램")}</option>
            {programs.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>
          <select
            aria-label={tr("공유 범위 필터")}
            value={scope}
            onChange={(e) => setScope(e.target.value)}
          >
            <option value="all">{tr("모든 범위")}</option>
            <option value="private">{tr("나만 보기")}</option>
            <option value="workspace">{tr("워크스페이스 공유")}</option>
            <option value="global">{tr("전체 공유")}</option>
          </select>
          <div className="view-toggle">
            <Button
              variant="ghost"
              size="icon"
              aria-label={tr("카드 보기")}
              aria-pressed={view === "grid"}
              onClick={() => setView("grid")}
            >
              <LayoutGrid size={17} />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label={tr("목록 보기")}
              aria-pressed={view === "list"}
              onClick={() => setView("list")}
            >
              <List size={17} />
            </Button>
          </div>
        </div>
        {loading ? (
          <p role="status">{tr("이미지를 불러오는 중…")}</p>
        ) : error ? (
          <div role="alert">
            {tr(error)}
            <Button variant="outline" onClick={() => setAttempt((a) => a + 1)}>
              {tr("다시 불러오기")}
            </Button>
          </div>
        ) : (
          <div className="collection-content with-resource-detail">
            <div>
              {view === "grid" ? (
                <div className="resource-grid visual-grid image-assets-grid">
                  {rows.map((a) => (
                    <div className="resource-card-wrapper" key={a.id}>
                      <button
                        type="button"
                        className="resource-card"
                        aria-pressed={a.id === selectedId}
                        onClick={() => select(a.id)}
                      >
                        <div className="graphic-preview">
                          <GraphicImagePreview
                            source={a.descriptor.url}
                            className="image-asset-thumbnail"
                            alt={a.metadata?.title ?? a.name}
                          />
                        </div>
                        <div className="resource-card-body">
                          <div className="resource-card-heading">
                            <h3>{a.metadata?.title ?? a.name}</h3>
                            <ChevronRight size={16} />
                          </div>
                          <p>
                            {a.original?.mimeType === "image/svg+xml"
                              ? tr("SVG 벡터")
                              : `${a.original?.width ?? a.width} × ${a.original?.height ?? a.height}px`}{" "}
                            ·{" "}
                            {imageBytes(a.original?.byteLength ?? a.byteLength)}
                          </p>
                          <div className="resource-card-meta">
                            {globallyShared(a.id, a.revision)
                              ? tr("전체 공유")
                              : a.access.scope === "private"
                                ? tr("나만 보기")
                                : tr("워크스페이스 공유")}
                          </div>
                        </div>
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <ResourceTable
                  rows={rows}
                  label={tr("이미지")}
                  rowId={(a) => a.id}
                  selectedId={selectedId}
                  resetKey={`${query}:${program}:${scope}`}
                  columns={[
                    {
                      id: "archive",
                      title: "보관",
                      sortable: false,
                      value: () => "",
                      render: (a) => (
                        <ResourceArchiveAction
                          kind="image"
                          id={a.id}
                          title={a.metadata?.title ?? a.name}
                          changed={() => {
                            select();
                            setAttempt((n) => n + 1);
                          }}
                        />
                      ),
                    },
                    {
                      id: "title",
                      title: "이름",
                      value: (a) => a.metadata?.title ?? a.name,
                      render: (a) => (
                        <Button variant="ghost" onClick={() => select(a.id)}>
                          {a.metadata?.title ?? a.name}
                        </Button>
                      ),
                    },
                    {
                      id: "size",
                      title: "크기·형식",
                      value: (a) =>
                        a.original?.mimeType === "image/svg+xml"
                          ? "SVG 벡터"
                          : `${a.original?.width ?? a.width} × ${a.original?.height ?? a.height}`,
                    },
                    {
                      id: "scope",
                      title: "공유 범위",
                      value: (a) =>
                        globallyShared(a.id, a.revision)
                          ? "전체 공유"
                          : a.access.scope === "private"
                            ? "나만 보기"
                            : "워크스페이스 공유",
                    },
                  ]}
                />
              )}
              {!rows.length && (
                <div className="panel empty-state">
                  <h2>
                    {items.length
                      ? tr("검색 결과가 없습니다")
                      : tr("등록된 이미지가 없습니다")}
                  </h2>
                  <p>
                    {tr("이미지 업로드로 제작에 사용할 원본을 등록하세요.")}
                  </p>
                </div>
              )}
            </div>
            <LibraryDetail
              title={tr("이미지·자산")}
              selected={selected?.metadata?.title ?? selected?.name}
              actions={
                selected && (
                  <ResourceArchiveAction
                    menu
                    kind="image"
                    id={selected.id}
                    title={selected.metadata?.title ?? selected.name}
                    changed={() => {
                      select();
                      setAttempt((n) => n + 1);
                    }}
                  />
                )
              }
              close={() => select()}
            >
              {selected && (
                <AssetDetail
                  key={`${selected.id}:${selected.metadata?.revision}`}
                  asset={selected}
                  programs={programs}
                  saved={(a) =>
                    setItems((old) => old.map((o) => (o.id === a.id ? a : o)))
                  }
                />
              )}
            </LibraryDetail>
          </div>
        )}
      </section>
    </GraphicImageSourceProvider>
  );
}
function AssetDetail({
  asset,
  programs,
  saved,
}: {
  asset: ImageAsset;
  programs: Program[];
  saved: (asset: ImageAsset) => void;
}) {
  useLocale();
  const api = useWorkspaceApi();
  const resolved = useGraphicImageSource(asset.descriptor.url);
  const image: ImageAssetData = {
    source: resolved.source,
    width: asset.original?.width ?? asset.width,
    height: asset.original?.height ?? asset.height,
    outputPixels: { width: asset.width, height: asset.height },
    mime: asset.original?.mimeType ?? "image/png",
    bytes: asset.original?.byteLength ?? asset.byteLength,
    fileName: asset.original?.fileName ?? asset.name,
    ownerId: asset.access.ownerActorId ?? "",
    scope: asset.metadata?.scope ?? asset.access.scope,
    description: asset.metadata?.description ?? "",
  };
  const item: Item = {
    id: asset.id,
    title: asset.metadata?.title ?? asset.name,
    program:
      programs.find((p) => p.id === asset.metadata?.programId)?.title ??
      "미지정",
    owner: "",
    status: "",
    date: "",
    detail: "",
    variant: 0,
  };
  const [downloadError, setDownloadError] = useState("");
  const command = useRef<{ payload: string; key: string } | null>(null);
  const save = async (draft: Readonly<ImageInfoDraft>) => {
    const body = {
      expectedRevision: asset.metadata?.revision,
      changes: {
        title: draft.title.trim(),
        description: draft.description,
        programId: programs.find((p) => p.title === draft.program)?.id ?? null,
        scope: draft.scope,
      },
    };
    const payload = JSON.stringify(body);
    if (command.current?.payload !== payload)
      command.current = { payload, key: crypto.randomUUID() };
    try {
      const a = api.asset(
        await api.json<StoredAsset>(
          `/assets/${encodeURIComponent(asset.id)}/revisions/${asset.revision}/metadata`,
          "PATCH",
          body,
          command.current.key,
        ),
      );
      if (a.kind !== "image") throw new Error("invalid_response");
      saved(a);
    } catch (e) {
      throw new Error(messageFor(e));
    }
  };
  return (
    <>
      <GraphicImagePreview
        source={asset.descriptor.url}
        alt={tr("원본 이미지 미리보기")}
      />
      {resolved.status === "error" && (
        <div role="status">
          <p>{tr("미리보기를 불러올 수 없습니다.")}</p>
          <Button variant="outline" size="sm" onClick={resolved.retry}>
            {tr("미리보기 다시 시도")}
          </Button>
        </div>
      )}
      {downloadError && <p role="alert">{downloadError}</p>}
      <GlobalShareControl
        kind="image"
        id={asset.id}
        revision={asset.revision}
        title={asset.metadata?.title ?? asset.name}
        localScope={image.scope}
      >
        {({ scope, select }) => (
          <ImageAssetDetails
            image={image}
            scopeLabel={
              scope === "all"
                ? tr("전체 공유")
                : scope === "private"
                  ? tr("나만 보기")
                  : tr("워크스페이스 공유")
            }
            download={
              <Button
                variant="outline"
                size="sm"
                onClick={async () => {
                  setDownloadError("");
                  try {
                    const source = asset.original?.url ?? asset.descriptor.url;
                    const target = graphicImageAssetPath(
                      source,
                      api.base,
                      location.origin,
                      asset.original ? "original" : "content",
                    );
                    const blob = await api.blob(
                      `${target.path}/${asset.original ? "original" : "content"}`,
                    );
                    const url = URL.createObjectURL(blob);
                    const link = document.createElement("a");
                    link.href = url;
                    link.download = image.fileName;
                    link.click();
                    setTimeout(() => URL.revokeObjectURL(url), 1000);
                  } catch (e) {
                    setDownloadError(messageFor(e));
                  }
                }}
              >
                <Download size={14} />
                {tr("원본 다운로드")}
              </Button>
            }
          >
            <ImageAssetEditDialogSurface
              item={item}
              image={image}
              draftKey={`${api.owner}:${api.workspace}:${asset.id}`}
              canEdit={
                api.allowed("asset.upload") &&
                !!asset.metadata &&
                (asset.access.scope === "workspace" ||
                  asset.access.ownerActorId === api.owner)
              }
              programs={programs}
              onSave={save}
              renderScope={(control) =>
                select({
                  id: control.id,
                  "data-slot": control["data-slot"],
                  localScope: control.value,
                  privateLabel: "나만 보기",
                  canSetPrivate: image.scope === "private",
                  disabled: control.disabled,
                  onLocalChange:
                    api.allowed("asset.upload") &&
                    asset.metadata &&
                    asset.access.ownerActorId === api.owner &&
                    image.scope === "private"
                      ? control.onChange
                      : undefined,
                })
              }
            />
          </ImageAssetDetails>
        )}
      </GlobalShareControl>
      {(asset.access.scope === "workspace" ||
        asset.access.ownerActorId === api.owner ||
        asset.metadata) && <ResourceProvenance kind="image" id={asset.id} />}
      <section className="resource-detail-section detail-conversation">
        <h3>
          <MessageSquare size={15} />
          {tr("소통")}
        </h3>
        <Button asChild variant="ghost" size="sm">
          <Link
            to="/communication"
            search={{
              workspace: api.workspace,
              resourcePage: "images",
              resource: asset.id,
            }}
          >
            {tr("관련 소통 보기")}
            <ArrowUpRight size={14} />
          </Link>
        </Button>
      </section>
    </>
  );
}
