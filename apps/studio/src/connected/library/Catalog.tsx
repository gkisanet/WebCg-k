import {
  Link,
  useLocation,
  useNavigate,
  useParams,
} from "@tanstack/react-router";
import {
  buildPromotedAssetId,
  type CatalogRecord,
  type CatalogSummary,
  gridDocumentSchema,
  gridGuideSchema,
  htmlDocumentSchema,
  htmlPluginSchema,
  htmlPublicationSchema,
  isShowPackageAssetId,
} from "@webcg/contracts";
import {
  ArrowUpRight,
  BookmarkPlus,
  ChevronRight,
  LayoutGrid,
  List,
  Pencil,
  Plus,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { ResourceEditAction } from "../../components/DetailPanel";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { GridEditorSurface } from "../../features/grid/GridEditorSurface";
import { GridPreview } from "../../features/grid/GridPreview";
import {
  createGrid,
  type GridDocument,
  gridEditorPath,
  gridLayout,
} from "../../features/grid/grid-model";
import { HtmlGraphicPreview } from "../../features/html-editor/HtmlGraphicPreview";
import { HtmlWorkbenchSurface } from "../../features/html-editor/HtmlWorkbenchSurface";
import {
  createHtmlDocument,
  createHtmlStarterDocument,
  type HtmlDocument,
  type HtmlGraphic,
  htmlEditorPath,
  htmlSessionKey,
} from "../../features/html-editor/html-graphic-document";
import {
  type CreationDraft,
  ResourceCreationDialogSurface,
} from "../../features/library/ResourceCreationDialogSurface";
import type { ProgramData } from "../../features/program/program-data";
import { formatLocale, tr, useLocale } from "../../i18n";
import type { Item } from "../../model";
import {
  type CuesheetRecord,
  type GraphicApi,
  messageFor,
  type Program,
} from "../../services/api";
import { graphicWriteFor } from "../../services/graphic-writes";
import type { WorkDestination } from "../../shell/WorkHeader";
import { useProductHtmlAi } from "../ai/html-ai";
import { useWorkspaceApi } from "../context";
import { workbenchGrid } from "../graphic-editor/graphic-workbench-resources";
import { ConnectedHtmlFonts } from "../html-editor/HtmlFonts";
import { ConnectedHtmlPhoto } from "../html-editor/HtmlPhoto";
import { ConnectedHtmlPublish } from "../html-editor/HtmlPublish";
import { connectedSearchParams } from "../shell/route-search";
import { CatalogMetadata } from "./CatalogMetadata";
import { validateCatalogRecord, validateCatalogSave } from "./catalog-write";
import { useGlobalShareStatus } from "./global-share-status";
import { htmlCueReturn } from "./html-cue-context";
import { LibraryDetail } from "./LibrarySurface";
import { libraryPages } from "./library-api";
import {
  ArchiveNavigation,
  ResourceArchiveAction,
} from "./ResourceArchiveAction";
import { ResourceProvenance } from "./ResourceProvenance";
import { ResourceTable } from "./ResourceTable";
import { useResourceSaveAs } from "./useResourceSaveAs";

type Kind = "grid" | "html";
const routeFor = (kind: Kind) =>
  kind === "grid" ? "/grids" : "/html-graphics";
const labelFor = (kind: Kind) =>
  kind === "grid" ? "그리드 가이드" : "HTML 그래픽";
const editorFor = (kind: Kind, id: string) =>
  kind === "grid" ? gridEditorPath(id) : htmlEditorPath(id);
export function validateCatalog(
  api: GraphicApi,
  raw: CatalogRecord,
  kind: Kind,
): CatalogRecord {
  return validateCatalogRecord(api, raw, kind);
}
export function canonicalGrid(grid: GridDocument) {
  return gridDocumentSchema.parse({
    ...grid,
    root: {
      kind: "layout",
      cells: gridLayout(grid.root).areas.map((a) => ({
        id: a.node.id,
        name: a.node.name,
        kind: "area",
        x: a.x,
        y: a.y,
        width: a.width,
        height: a.height,
      })),
    },
  });
}
export function canonicalHtml(document: HtmlDocument) {
  return htmlDocumentSchema.parse({
    ...document,
    layout: { ...document.layout, grid: canonicalGrid(document.layout.grid) },
  });
}
function htmlFor(record: CatalogRecord): HtmlDocument {
  const value = htmlPluginSchema.parse(record.value);
  return (
    value.document ?? {
      ...createHtmlDocument(),
      // Legacy HTML without a structured document must not inherit starter styling/fields.
      css: "",
      fields: [],
      values: {},
      html: value.html,
      revision: `catalog-${record.id}-${record.revision}`,
    }
  );
}
function gridFor(api: GraphicApi, record: CatalogRecord) {
  return workbenchGrid(record, {
    workspaceId: api.workspace,
    ownerId: api.owner,
  }).grid;
}
function itemFor(record: CatalogRecord, programs: Program[]): Item {
  return {
    id: record.id,
    title: record.value.title,
    program:
      programs.find((p) => p.id === record.value.programId)?.title ??
      (record.value.kind === "html" ? "공용" : "미지정"),
    owner: "",
    date: new Date(record.updatedAt).toLocaleDateString(formatLocale()),
    status: "작성 중",
    variant: 0,
    detail: `${record.value.width} × ${record.value.height}`,
  };
}
export function CatalogCollection({ kind }: { kind: Kind }) {
  useLocale();
  const api = useWorkspaceApi();
  const globallyShared = useGlobalShareStatus(kind);
  useSyncExternalStore(api.session.subscribe, api.session.snapshot);
  const navigate = useNavigate();
  const params = connectedSearchParams(
    useLocation({ select: (l) => l.searchStr }),
  );
  const [records, setRecords] = useState<CatalogRecord[]>([]),
    [programs, setPrograms] = useState<Program[]>([]),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState(""),
    [program, setProgram] = useState(params.get("program") || "all"),
    [view, setView] = useState<"grid" | "list">("grid"),
    [libraryTier, setLibraryTier] = useState<"manual" | "show-package">(
      "manual",
    ),
    [promoting, setPromoting] = useState(false),
    [promoteNotice, setPromoteNotice] = useState("");
  const createCommand = useRef<{
    signature: string;
    id: string;
    key: string;
  } | null>(null);
  useEffect(() => {
    void attempt;
    const abort = new AbortController();
    setLoading(true);
    setError("");
    setRecords([]);
    void Promise.all([
      libraryPages<CatalogSummary>(api, `/catalog/${kind}`, abort.signal),
      libraryPages<Program>(api, "/programs", abort.signal, 100),
    ])
      .then(async ([summaries, p]) => {
        const actual: CatalogRecord[] = [];
        for (const summary of summaries)
          actual.push(
            validateCatalog(
              api,
              await api.request<CatalogRecord>(
                `/catalog/${kind}/${encodeURIComponent(summary.id)}`,
                { signal: abort.signal },
              ),
              kind,
            ),
          );
        if (!abort.signal.aborted) {
          setRecords(actual);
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
  }, [api, kind, attempt]);
  const search = (patch: Record<string, string | undefined>) => {
    const s = Object.fromEntries(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) delete s[k];
      else s[k] = v;
    }
    void navigate({
      to: routeFor(kind),
      search: { ...s, workspace: api.workspace },
      resetScroll: false,
    });
  };
  const selected = records.find((r) => r.id === params.get("item"));
  useEffect(() => {
    if (kind !== "html" || !selected) return;
    if (isShowPackageAssetId(selected.id)) {
      setLibraryTier("show-package");
    }
  }, [kind, selected]);
  const updated = (record: CatalogRecord) =>
    setRecords((old) => [
      ...old.filter((r) => r.id !== record.id),
      validateCatalog(api, record, kind),
    ]);
  const packageCount =
    kind === "html"
      ? records.filter((r) => isShowPackageAssetId(r.id)).length
      : 0;
  const manualCount = records.length - packageCount;
  const tierRecords =
    kind === "html"
      ? records.filter((r) =>
          libraryTier === "show-package"
            ? isShowPackageAssetId(r.id)
            : !isShowPackageAssetId(r.id),
        )
      : records;
  const rows = tierRecords.filter(
    (r) =>
      r.value.title.toLowerCase().includes(query.trim().toLowerCase()) &&
      (program === "all" || r.value.programId === program),
  );
  const promoteHtmlRecord = async (record: CatalogRecord) => {
    if (kind !== "html" || promoting || !api.allowed("draft.edit")) return;
    setPromoting(true);
    setPromoteNotice("");
    try {
      const promotedId = buildPromotedAssetId(
        record.id,
        crypto.randomUUID().slice(0, 6),
      );
      const cleanedTitle =
        record.value.title.replace(/^\[[^\]]+\]\s*/, "").trim() ||
        record.value.title;
      const actual = validateCatalog(
        api,
        await api.json<CatalogRecord>(
          "/catalog/html",
          "POST",
          {
            id: promotedId,
            scope: "private",
            value: {
              ...structuredClone(record.value),
              title: cleanedTitle,
            },
          },
          crypto.randomUUID(),
        ),
        "html",
      );
      setRecords((old) => [...old, actual]);
      setLibraryTier("manual");
      setPromoteNotice(tr("공용 HTML 그래픽 라이브러리로 승격했습니다."));
      search({ item: actual.id });
    } catch (reason) {
      setPromoteNotice(messageFor(reason));
    } finally {
      setPromoting(false);
    }
  };
  const programKnown =
    program === "all" || programs.some((p) => p.id === program);
  const create = async (draft: Readonly<CreationDraft>) => {
    const signature = JSON.stringify(draft);
    if (createCommand.current?.signature !== signature)
      createCommand.current = {
        signature,
        id: crypto.randomUUID(),
        key: crypto.randomUUID(),
      };
    const command = createCommand.current;
    const [width = 1920, height = 1080] = draft.size.split("x").map(Number);
    const value =
      kind === "grid"
        ? {
            kind,
            title: draft.name.trim(),
            description: "",
            width,
            height,
            columns: 1,
            rows: 1,
            safePercent: 5,
            programId: draft.program || null,
            document: canonicalGrid(createGrid(draft.preset, width, height)),
          }
        : {
            kind,
            title: draft.name.trim(),
            description: "",
            width: 1920,
            height: 1080,
            programId: draft.program || null,
            html: "",
            document: canonicalHtml(createHtmlStarterDocument()),
          };
    const actual = validateCatalog(
      api,
      await api.json<CatalogRecord>(
        `/catalog/${kind}`,
        "POST",
        { id: command.id, scope: "private", value },
        command.key,
      ),
      kind,
    );
    await navigate({
      to: editorFor(kind, actual.id),
      search: { workspace: api.workspace },
      replace: true,
    });
  };
  return (
    <section className="page collection-page">
      <div className="page-heading">
        <div>
          <div className="eyebrow">{tr("라이브러리")}</div>
          <h1>
            {labelFor(kind)}{" "}
            <span className="title-count">{records.length}</span>
          </h1>
        </div>
        {api.allowed("draft.edit") && (
          <Button
            disabled={loading || !!error || !programKnown}
            onClick={() => search({ create: kind })}
          >
            <Plus size={16} />
            {kind === "grid" ? tr("새 그리드") : tr("새 HTML 그래픽")}
          </Button>
        )}
      </div>
      <ArchiveNavigation kind={kind} changed={() => setAttempt((a) => a + 1)} />
      {kind === "html" &&
        (packageCount > 0 || libraryTier === "show-package") && (
          <div
            className="collection-tier-tabs"
            role="tablist"
            aria-label={tr("자산 계층 구분")}
          >
            <Button
              type="button"
              variant={libraryTier === "manual" ? "default" : "outline"}
              size="sm"
              role="tab"
              aria-selected={libraryTier === "manual"}
              onClick={() => setLibraryTier("manual")}
            >
              {tr("직접 만든 HTML 그래픽")} ({manualCount})
            </Button>
            <Button
              type="button"
              variant={libraryTier === "show-package" ? "default" : "outline"}
              size="sm"
              role="tab"
              aria-selected={libraryTier === "show-package"}
              onClick={() => setLibraryTier("show-package")}
            >
              {tr("쇼 빌더 패키지")} ({packageCount})
            </Button>
          </div>
        )}
      <div className="collection-toolbar">
        <Input
          aria-label={tr("{{value0}} 검색", { value0: labelFor(kind) })}
          placeholder={tr("이름 검색")}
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
        <p role="status">{tr("불러오는 중…")}</p>
      ) : error ? (
        <p role="alert">
          {tr(error)}
          <Button variant="outline" onClick={() => setAttempt((a) => a + 1)}>
            {tr("다시 불러오기")}
          </Button>
        </p>
      ) : (
        <div className="collection-content with-resource-detail">
          <div>
            {view === "grid" ? (
              <div className="resource-grid visual-grid">
                {rows.map((r) => (
                  <div className="resource-card-wrapper" key={r.id}>
                    <button
                      type="button"
                      className="resource-card"
                      aria-pressed={r.id === selected?.id}
                      onClick={() => search({ item: r.id })}
                    >
                      {kind === "grid" ? (
                        <GridPreview
                          title={r.value.title}
                          grid={gridFor(api, r)}
                        />
                      ) : (
                        <HtmlGraphicPreview
                          compact
                          guides={false}
                          doc={htmlFor(r)}
                          step={htmlFor(r).steps[0]?.id ?? ""}
                        />
                      )}
                      <div className="resource-card-body">
                        <div className="resource-card-heading">
                          <h3>{r.value.title}</h3>
                          <ChevronRight size={16} />
                        </div>
                        <p>
                          {r.value.width} × {r.value.height} · r{r.revision}
                          {r.sharedFrom &&
                            tr(" · 고정본 (원본 r{{value0}})", {
                              value0: r.sharedFrom.revision,
                            })}
                        </p>
                        <div className="resource-card-meta">
                          {globallyShared(r.id, r.revision)
                            ? tr("전체 공유")
                            : r.access.scope === "private"
                              ? tr("나만 보기")
                              : tr("워크스페이스 공유")}{" "}
                          ·{" "}
                          {new Date(r.updatedAt).toLocaleDateString(
                            formatLocale(),
                          )}
                        </div>
                      </div>
                    </button>
                    <ResourceEditAction
                      card
                      label={
                        kind === "grid"
                          ? tr("그리드 에디터 열기")
                          : tr("HTML 에디터 열기")
                      }
                    >
                      <Link
                        to={editorFor(kind, r.id)}
                        search={{ workspace: api.workspace }}
                      >
                        <Pencil size={15} />
                      </Link>
                    </ResourceEditAction>
                  </div>
                ))}
              </div>
            ) : (
              <ResourceTable
                rows={rows}
                label={labelFor(kind)}
                rowId={(r) => r.id}
                selectedId={selected?.id}
                resetKey={`${query}:${program}`}
                columns={[
                  {
                    id: "archive",
                    title: "보관",
                    sortable: false,
                    value: () => "",
                    render: (r) => (
                      <ResourceArchiveAction
                        kind={kind}
                        id={r.id}
                        title={r.value.title}
                        changed={() => {
                          search({ item: undefined });
                          setAttempt((a) => a + 1);
                        }}
                      />
                    ),
                  },
                  {
                    id: "title",
                    title: "이름",
                    value: (r) => r.value.title,
                    render: (r) => (
                      <Button
                        variant="ghost"
                        onClick={() => search({ item: r.id })}
                      >
                        {r.value.title}
                      </Button>
                    ),
                  },
                  { id: "revision", title: "버전", value: (r) => r.revision },
                  { id: "updated", title: "수정일", value: (r) => r.updatedAt },
                  {
                    id: "edit",
                    title: "편집",
                    sortable: false,
                    value: () => "",
                    render: (r) => (
                      <ResourceEditAction
                        label={
                          kind === "grid"
                            ? tr("그리드 에디터 열기")
                            : tr("HTML 에디터 열기")
                        }
                      >
                        <Link
                          to={editorFor(kind, r.id)}
                          search={{ workspace: api.workspace }}
                        >
                          <Pencil size={15} />
                        </Link>
                      </ResourceEditAction>
                    ),
                  },
                ]}
              />
            )}{" "}
            {!rows.length && (
              <div className="panel empty-state">
                <h2>
                  {records.length
                    ? tr("검색 결과가 없습니다")
                    : tr("저장된 {{value0}}가 없습니다", {
                        value0: labelFor(kind),
                      })}
                </h2>
                <p>{tr("새로 만들어 제작을 시작하세요.")}</p>
              </div>
            )}
          </div>
          <LibraryDetail
            title={labelFor(kind)}
            selected={selected?.value.title}
            actions={
              selected && (
                <ResourceArchiveAction
                  menu
                  kind={kind}
                  id={selected.id}
                  title={selected.value.title}
                  changed={() => {
                    search({ item: undefined });
                    setAttempt((a) => a + 1);
                  }}
                />
              )
            }
            close={() => search({ item: undefined })}
          >
            {selected && (
              <>
                <section className="resource-detail-section">
                  {kind === "grid" ? (
                    <GridPreview
                      title={selected.value.title}
                      grid={gridFor(api, selected)}
                    />
                  ) : (
                    <HtmlGraphicPreview
                      guides={false}
                      doc={htmlFor(selected)}
                      step={htmlFor(selected).steps[0]?.id ?? ""}
                    />
                  )}
                </section>
                {kind === "html" &&
                  isShowPackageAssetId(selected.id) &&
                  api.allowed("draft.edit") && (
                    <section className="resource-detail-section show-pkg-promote-card">
                      <strong>
                        {tr("쇼 빌더 패키지 자산 (격리 보관 중)")}
                      </strong>
                      <p>
                        {tr(
                          "이 HTML 그래픽은 쇼 빌더에서 자동 생성되어 직접 만든 그래픽 목록과 분리되어 있습니다. 다른 방송에서도 재사용하려면 공용 라이브러리로 승격하세요.",
                        )}
                      </p>
                      <div className="show-pkg-promote-actions">
                        <Button
                          type="button"
                          size="sm"
                          disabled={promoting}
                          onClick={() => void promoteHtmlRecord(selected)}
                        >
                          <BookmarkPlus size={15} />
                          {promoting
                            ? tr("승격하는 중…")
                            : tr("공용 라이브러리로 승격")}
                        </Button>
                      </div>
                      {promoteNotice && (
                        <p role="status" className="show-pkg-promote-status">
                          {promoteNotice}
                        </p>
                      )}
                    </section>
                  )}
                <CatalogMetadata
                  key={`${api.owner}:${api.workspace}:${selected.id}`}
                  record={selected}
                  updated={updated}
                />
                <ResourceProvenance kind={kind} id={selected.id} />
                <section className="resource-detail-section detail-conversation">
                  <h3>{tr("소통")}</h3>
                  <Button asChild variant="ghost" size="sm">
                    <Link
                      to="/communication/"
                      search={{
                        workspace: api.workspace,
                        resourcePage: kind === "grid" ? "grids" : "html",
                        resource: selected.id,
                        source: "catalog",
                        revision: String(selected.revision),
                      }}
                    >
                      {tr("관련 소통 보기")}
                      <ArrowUpRight size={14} />
                    </Link>
                  </Button>
                </section>
              </>
            )}
          </LibraryDetail>
        </div>
      )}
      {params.get("create") === kind &&
        api.allowed("draft.edit") &&
        !loading &&
        programKnown && (
          <ResourceCreationDialogSurface
            kind={kind}
            draftKey={`${api.owner}:${api.workspace}:${kind}${program !== "all" ? `:${program}` : ""}`}
            programId={program !== "all" ? program : undefined}
            programs={programs.map((p) => ({ ...p, slots: p.slots ?? [] }))}
            themes={[]}
            close={() => search({ create: undefined })}
            onCreate={create}
            onCreateError={(e) => setError(messageFor(e))}
            error={error}
          />
        )}
    </section>
  );
}
export function CatalogWorkspace({ kind }: { kind: Kind }) {
  useLocale();
  const api = useWorkspaceApi();
  const params = useParams({ strict: false }) as {
    gridId?: string;
    htmlId?: string;
  };
  const search = useLocation({ select: (l) => l.searchStr });
  return (
    <CatalogWorkspaceSession
      key={`${api.owner}:${api.workspace}:${kind}:${params.gridId ?? params.htmlId}:${connectedSearchParams(search).get("revision") ?? "draft"}`}
      kind={kind}
    />
  );
}
function CatalogWorkspaceSession({ kind }: { kind: Kind }) {
  useLocale();
  const api = useWorkspaceApi();
  const aiClient = useProductHtmlAi(api);
  useSyncExternalStore(api.session.subscribe, api.session.snapshot);
  const params = useParams({ strict: false }) as {
    gridId?: string;
    htmlId?: string;
  };
  const id = kind === "grid" ? params.gridId : params.htmlId;
  const saveAs = useResourceSaveAs(api, kind, id ?? "");
  const query = connectedSearchParams(
    useLocation({ select: (l) => l.searchStr }),
  );
  const fixedRevision =
    kind === "html" &&
    query.get("cue") &&
    /^r[1-9]\d*$/.test(query.get("revision") ?? "")
      ? Number(query.get("revision")?.slice(1))
      : null;
  const [publicationLocked, setPublicationLocked] = useState(false);
  const [record, setRecord] = useState<CatalogRecord | null>(null),
    [programs, setPrograms] = useState<Program[]>([]),
    [grids, setGrids] = useState<ProgramData["grids"]>([]),
    [error, setError] = useState("");
  const [auxiliaryError, setAuxiliaryError] = useState(""),
    [loadAttempt, retryLoad] = useState(0),
    [auxiliaryAttempt, retryAuxiliary] = useState(0),
    [cueReturn, setCueReturn] = useState<WorkDestination>(),
    [refreshing, setRefreshing] = useState(false),
    [refreshError, setRefreshError] = useState("");
  const lifetime = useRef(true);
  useEffect(() => {
    lifetime.current = true;
    return () => {
      lifetime.current = false;
    };
  }, []);
  const writer = useMemo(
    () =>
      graphicWriteFor<CatalogRecord>(
        api,
        `catalog:${kind}:${id}:${fixedRevision ?? "draft"}`,
        (value, command) =>
          validateCatalogSave(api, kind, id ?? "", value, command),
      ),
    [api, kind, id, fixedRevision],
  );
  const command = useSyncExternalStore(
    writer.subscribe,
    writer.snapshot,
    writer.snapshot,
  );
  const refreshRecord = useCallback(async () => {
    if (!id || fixedRevision || !api.allowed()) return;
    setRefreshing(true);
    setRefreshError("");
    try {
      const latest = validateCatalogRecord(
        api,
        await api.request<CatalogRecord>(
          `/catalog/${kind}/${encodeURIComponent(id)}`,
        ),
        kind,
        id,
      );
      if (lifetime.current) {
        setRecord(latest);
        writer.clearError();
      }
    } catch (cause) {
      if (lifetime.current) setRefreshError(messageFor(cause));
    } finally {
      if (lifetime.current) setRefreshing(false);
    }
  }, [api, kind, id, fixedRevision, writer]);
  useEffect(() => {
    if (command.conflict) void refreshRecord();
  }, [command.conflict, refreshRecord]);
  useEffect(() => {
    void loadAttempt;
    if (!id) return;
    const abort = new AbortController();
    setRecord(null);
    setError("");
    void (async () => {
      const r = await (fixedRevision
        ? api
            .request(
              `/html-publications/${encodeURIComponent(id)}/revisions/${fixedRevision}`,
              { signal: abort.signal },
            )
            .then((raw): CatalogRecord => {
              const pub = htmlPublicationSchema.parse(raw);
              if (
                pub.workspaceId !== api.workspace ||
                pub.id !== id ||
                pub.revision !== fixedRevision
              )
                throw new Error("invalid_response");
              return {
                id: pub.id,
                workspaceId: pub.workspaceId,
                revision: pub.revision,
                updatedAt: pub.createdAt,
                access: { scope: "workspace", ownerActorId: null },
                sharedFrom: { id: pub.id, revision: pub.sourceVersion },
                value: {
                  kind: "html",
                  title: pub.title,
                  description: "",
                  programId: pub.programId,
                  html: pub.document.html,
                  width: pub.document.layout.grid.width,
                  height: pub.document.layout.grid.height,
                  document: pub.document,
                },
              };
            })
        : api.request<CatalogRecord>(
            `/catalog/${kind}/${encodeURIComponent(id)}`,
            { signal: abort.signal },
          ));
      if (!abort.signal.aborted) {
        setRecord(validateCatalogRecord(api, r, kind, id));
      }
    })().catch((e) => {
      if (!abort.signal.aborted) setError(messageFor(e));
    });
    return () => abort.abort();
  }, [api, kind, id, fixedRevision, loadAttempt]);
  useEffect(() => {
    void auxiliaryAttempt;
    const abort = new AbortController();
    setAuxiliaryError("");
    void (async () => {
      const p = await libraryPages<Program>(
        api,
        "/programs",
        abort.signal,
        100,
      );
      if (abort.signal.aborted) return;
      setPrograms(p);
      if (kind !== "html" || fixedRevision) return;
      const summaries = await libraryPages<CatalogSummary>(
        api,
        "/catalog/grid",
        abort.signal,
      );
      const guides: ProgramData["grids"] = [];
      let failed = false;
      for (let offset = 0; offset < summaries.length; offset += 6) {
        abort.signal.throwIfAborted();
        const results = await Promise.allSettled(
          summaries.slice(offset, offset + 6).map(async (summary) => {
            const entry = validateCatalogRecord(
              api,
              await api.request<CatalogRecord>(
                `/catalog/grid/${encodeURIComponent(summary.id)}`,
                { signal: abort.signal },
              ),
              "grid",
              summary.id,
            );
            return { ...itemFor(entry, p), grid: gridFor(api, entry) };
          }),
        );
        for (const result of results) {
          if (result.status === "fulfilled") guides.push(result.value);
          else failed = true;
        }
      }
      if (abort.signal.aborted) return;
      setGrids(guides);
      if (failed)
        setAuxiliaryError(
          "일부 그리드를 불러오지 못했습니다. 현재 제작 영역은 유지됩니다.",
        );
    })().catch(() => {
      if (!abort.signal.aborted)
        setAuxiliaryError(
          "제작 참고 자료를 불러오지 못했습니다. 현재 작업은 계속할 수 있습니다.",
        );
    });
    return () => abort.abort();
  }, [api, kind, fixedRevision, auxiliaryAttempt]);
  const cueId = query.get("cue"),
    selectedId = query.get("fromCueWork");
  useEffect(() => {
    setCueReturn(undefined);
    if (kind !== "html" || !id || !cueId) return;
    const abort = new AbortController();
    void api
      .request<CuesheetRecord>(`/cuesheets/${encodeURIComponent(cueId)}`, {
        signal: abort.signal,
      })
      .then((cue) => {
        if (!abort.signal.aborted)
          setCueReturn(
            htmlCueReturn({
              workspaceId: api.workspace,
              htmlId: id,
              revision: fixedRevision,
              cueId,
              selectedId,
              record: cue,
            }),
          );
      })
      .catch(() => {});
    return () => abort.abort();
  }, [api, kind, id, cueId, selectedId, fixedRevision]);
  const empty = useMemo<ProgramData>(
    () => ({
      programs: programs.map((p) => ({
        id: p.id,
        title: p.title,
        program: p.title,
        owner: "",
        status: "",
        date: "",
        detail: "",
        variant: 0,
        slots: p.slots ?? [],
        defaultTheme: null,
      })),
      grids,
      graphics: [],
      themes: [],
      cues: [],
      htmlGraphics: [],
      projects: [],
    }),
    [programs, grids],
  );
  if (error)
    return (
      <section className="page">
        <p role="alert">{tr(error)}</p>
        <Button
          variant="outline"
          onClick={() => retryLoad((value) => value + 1)}
        >
          {tr("저장본 다시 불러오기")}
        </Button>
      </section>
    );
  if (!record)
    return (
      <p className="page" role="status">
        {tr("저장본을 불러오는 중…")}
      </p>
    );
  const save = async (value: CatalogRecord["value"]) => {
    const body = { expectedRevision: record.revision, value };
    const r = await writer.execute(
      "catalog.save",
      `/catalog/${kind}/${encodeURIComponent(record.id)}`,
      "PUT",
      body,
    );
    if (!r)
      throw new Error(
        writer.snapshot().error || "이전 저장 결과를 먼저 확인해 주세요.",
      );
    if (lifetime.current) setRecord(r);
    return r.revision;
  };
  const recover = async () => {
    const result = await (writer.snapshot().recovery === "retry"
      ? writer.retry()
      : writer.recover());
    if (result && lifetime.current) {
      setRecord(result);
      await refreshRecord();
    }
  };
  const saveBlocked =
    !!command.pending || command.busy || refreshing || !!refreshError;
  const saveRecovery =
    command.pending ||
    command.error ||
    refreshing ||
    refreshError ||
    auxiliaryError ? (
      <div
        className={kind === "html" ? "hg-warning" : "grid-conflict"}
        role="status"
      >
        {command.error && <p>{command.error}</p>}
        {command.pending && (
          <Button
            variant="outline"
            disabled={command.busy || !api.allowed("draft.edit")}
            onClick={() => void recover()}
          >
            {command.busy
              ? tr("확인 중…")
              : command.recovery === "retry"
                ? tr("같은 요청 다시 시도")
                : tr("저장 결과 확인")}
          </Button>
        )}
        {refreshing && (
          <p>{tr("최신 저장본을 확인하고 있습니다. 내 초안은 유지됩니다.")}</p>
        )}
        {refreshError && (
          <>
            <p>{refreshError}</p>
            <Button
              variant="outline"
              disabled={refreshing || !!command.pending}
              onClick={() => void refreshRecord()}
            >
              {tr("최신 저장본 다시 확인")}
            </Button>
          </>
        )}
        {auxiliaryError && (
          <>
            <p>{auxiliaryError}</p>
            <Button
              variant="ghost"
              onClick={() => retryAuxiliary((value) => value + 1)}
            >
              {tr("참고 자료 다시 확인")}
            </Button>
          </>
        )}
      </div>
    ) : null;
  const canEdit =
    api.allowed("draft.edit") && !record.sharedFrom && !publicationLocked;
  const item = itemFor(record, programs);
  return kind === "grid" ? (
    <GridEditorSurface
      connected
      key={`${api.owner}:${api.workspace}:${record.id}`}
      workspaceId={api.workspace}
      sourceRevision={record.revision}
      saveBlocked={saveBlocked}
      saveRecovery={saveRecovery}
      item={{ ...item, grid: gridFor(api, record) }}
      draftKey={`${api.owner}:${api.workspace}:${record.id}`}
      canDesign={canEdit}
      saveAsRecovery={saveAs.recovery}
      onSaveAs={
        api.allowed("draft.edit")
          ? (draft) =>
              saveAs.save(() => {
                const value = gridGuideSchema.parse(record.value);
                return {
                  id: crypto.randomUUID(),
                  scope: "private",
                  source: { id: record.id, revision: record.revision },
                  value: {
                    ...value,
                    title: draft.title,
                    width: draft.grid.width,
                    height: draft.grid.height,
                    safePercent: draft.grid.safe,
                    document: canonicalGrid(draft.grid),
                  },
                };
              })
          : undefined
      }
      onSave={(draft) => {
        const value = gridGuideSchema.parse(record.value);
        return save({
          ...value,
          title: draft.title,
          width: draft.grid.width,
          height: draft.grid.height,
          safePercent: draft.grid.safe,
          document: canonicalGrid(draft.grid),
        });
      }}
    />
  ) : (
    <HtmlWorkbenchSurface
      aiClient={aiClient}
      connected
      cueReturn={cueReturn}
      saveBlocked={saveBlocked}
      saveRecovery={saveRecovery}
      graphic={
        {
          ...item,
          version: record.revision,
          document: htmlFor(record),
          programId: record.value.programId ?? undefined,
        } as HtmlGraphic
      }
      storageKey={htmlSessionKey(
        `product:${api.workspace}`,
        api.owner,
        fixedRevision ? `${record.id}:publication:${fixedRevision}` : record.id,
      )}
      workspaceId={api.workspace}
      themeReturn={
        query.get("theme") &&
        programs.some((p) => p.id === query.get("program"))
          ? {
              label: `${programs.find((p) => p.id === query.get("program"))?.title} 테마`,
              get ariaLabel() {
                return tr("프로그램 테마로 돌아가기");
              },
              to: `/programs/${encodeURIComponent(query.get("program") ?? "")}/`,
              search: {
                workspace: api.workspace,
                tab: "design",
                theme: query.get("theme") ?? "",
              },
            }
          : undefined
      }
      theme={
        document.documentElement.classList.contains("dark") ? "dark" : "light"
      }
      data={empty}
      canDesign={canEdit}
      saveAsRecovery={saveAs.recovery}
      onSaveAs={
        api.allowed("draft.edit")
          ? (doc, title) =>
              saveAs.save(() => {
                const value = htmlPluginSchema.parse(record.value);
                return {
                  id: crypto.randomUUID(),
                  scope: "private",
                  source: { id: record.id, revision: record.revision },
                  value: {
                    ...value,
                    title,
                    html: doc.html,
                    width: doc.layout.grid.width,
                    height: doc.layout.grid.height,
                    document: canonicalHtml(doc),
                  },
                };
              })
          : undefined
      }
      onSave={async (doc, expected) => {
        if (expected !== record.revision)
          throw new Error("저장본이 바뀌었습니다.");
        const value = htmlPluginSchema.parse(record.value);
        return save({
          ...value,
          html: doc.html,
          width: doc.layout.grid.width,
          height: doc.layout.grid.height,
          document: canonicalHtml(doc),
        });
      }}
      publicationActions={(blocked) =>
        record.sharedFrom ? null : (
          <ConnectedHtmlPublish
            record={record}
            programs={programs}
            blocked={blocked || saveBlocked}
            onLock={setPublicationLocked}
          />
        )
      }
      fontTools={(doc, change, disabled) => (
        <ConnectedHtmlFonts
          doc={doc}
          change={change}
          disabled={disabled}
          scope={record.access.scope}
        />
      )}
      photoInput={(field, value, change, input) => (
        <ConnectedHtmlPhoto
          inputId={input.id}
          field={field}
          value={value}
          change={change}
          disabled={!canEdit || input.disabled}
          scope={record.access.scope}
        />
      )}
    />
  );
}
