import {
  Link,
  useBlocker,
  useLocation,
  useNavigate,
} from "@tanstack/react-router";
import type { PaginationState, SortingState } from "@tanstack/react-table";
import {
  isShowPackageAssetId,
  type NotificationItem,
  type ProgramDesignCatalog,
  type ProgramDesignVersion,
  programDesignVersionSchema,
  type ThreadSummary,
} from "@webcg/contracts";
import {
  ArrowUpDown,
  Bell,
  ChevronRight,
  FileText,
  Globe,
  LayoutGrid,
  List,
  LockKeyhole,
  MessageSquare,
  Pencil,
  Plus,
  Search,
  Users,
  X,
} from "lucide-react";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { emptyDateFilter } from "../../components/broadcast-date";
import { ResourceEditAction } from "../../components/DetailPanel";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { GraphicArtwork } from "../../features/graphic-editor/GraphicArtwork";
import { GraphicImageSourceProvider } from "../../features/graphic-editor/GraphicImageSource";
import type { GraphicDocument } from "../../features/graphic-editor/graphic-document";
import { GraphicFontProvider } from "../../features/graphic-editor/graphic-font-context";
import {
  CollectionPaginationSurface,
  CollectionTableSurface,
  type Column,
  useCollectionTableSurface,
} from "../../features/library/CollectionTableSurface";
import {
  type CreationDraft,
  ResourceCreationDialogSurface,
} from "../../features/library/ResourceCreationDialogSurface";
import { formatLocale, tr, useLocale } from "../../i18n";
import type { Item } from "../../model";
import {
  type DraftRecord,
  type DraftSummary,
  messageFor,
  type Page,
  type Program,
  type PublicationSummary,
} from "../../services/api";
import { graphicWriteFor } from "../../services/graphic-writes";
import { pageById } from "../../shell/navigation-catalog";
import { useWorkspaceApi } from "../context";
import { useGlobalShareStatus } from "../library/global-share-status";
import {
  ArchiveNavigation,
  ResourceArchiveAction,
} from "../library/ResourceArchiveAction";
import { connectedSearchParams } from "../shell/route-search";
import { GraphicPublicationDetail } from "./GraphicPublicationDetail";
import { GraphicResourceDetail } from "./GraphicResourceDetail";
import { ThemePublicationPreview } from "./GraphicThemePreview";
import { readGraphicResourceInfo } from "./graphic-resource-info";
import {
  defaultGraphicTheme,
  type GraphicThemeCatalog,
  type GraphicThemeChoice,
  graphicThemeChoices,
  readGraphicThemeCatalog,
} from "./graphic-theme-catalog";
import {
  staticEditorDocumentForDraft,
  staticEditorSourceForDraft,
} from "./static-editor-document";
import {
  emptyStaticEditorDraft,
  StaticEditorResources,
} from "./static-editor-save";
import { useGraphicFonts } from "./useGraphicFonts";

type View = {
  query: string;
  program: string;
  status: string;
  libraryTier: "manual" | "show-package";
  view: "grid" | "list";
  sorting: SortingState;
  pagination: PaginationState;
};
const viewCache = new Map<string, View>();
type Data = {
  drafts: DraftSummary[];
  publications: PublicationSummary[];
  programs: Program[];
  themes: (ProgramDesignVersion & { programId: string })[];
  members: { actorId: string; label: string }[];
  themeCatalogs: GraphicThemeCatalog[];
};
type Row = Item & {
  summary: DraftSummary;
  publication?: PublicationSummary;
  displayTheme?: GraphicThemeChoice;
};

/** The existing visual collection layout, using actual source and publication records. */
export function Graphics() {
  useLocale();
  const api = useWorkspaceApi();
  const globallyShared = useGlobalShareStatus("graphic");
  const isGlobal = (row: Row) =>
    row.publication
      ? globallyShared(row.publication.graphicId, row.publication.revision)
      : false;
  const fonts = useGraphicFonts(api, "private");
  useSyncExternalStore(
    api.session.subscribe,
    api.session.snapshot,
    api.session.snapshot,
  );
  const navigate = useNavigate();
  const search = useLocation({ select: (location) => location.searchStr });
  const params = useMemo(() => connectedSearchParams(search), [search]);
  const page = pageById("graphics");
  const identity = `${api.owner}:${api.workspace}:graphics`;
  const [filter, setFilter] = useState<View>(
    () =>
      viewCache.get(identity) ?? {
        query: "",
        program: "all",
        status: "all",
        libraryTier: "manual",
        view: "grid",
        sorting: [],
        pagination: { pageIndex: 0, pageSize: 10 },
      },
  );
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const resources = useMemo(
    () => new StaticEditorResources(api, window.location.origin),
    [api],
  );
  const writer = useMemo(
    () =>
      graphicWriteFor<DraftRecord>(api, "creation", (value) =>
        api.record(value),
      ),
    [api],
  );
  const command = useSyncExternalStore(
    writer.subscribe,
    writer.snapshot,
    writer.snapshot,
  );
  const root = useRef<HTMLDivElement>(null);
  const canDesign = api.allowed("draft.edit");
  const selectedId = params.get("item") ?? "";
  const creating = params.get("create") === "graphic";
  useBlocker({
    shouldBlockFn: () =>
      !!command.pending &&
      !window.confirm("확인 중인 생성 요청이 있습니다. 화면을 떠나시겠습니까?"),
    enableBeforeUnload: !!command.pending,
  });
  useEffect(() => {
    viewCache.set(identity, filter);
  }, [identity, filter]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Retry and child saves refresh the current collection.
  useEffect(() => {
    const abort = new AbortController();
    setError("");
    const all = async <T,>(path: string) => {
      const items: T[] = [];
      let after: string | null = null;
      const seen = new Set<string>();
      do {
        const value: Page<T> = await api.request(
          `${path}${path.includes("?") ? "&" : "?"}limit=100${after ? `&after=${encodeURIComponent(after)}` : ""}`,
          { signal: abort.signal },
        );
        if (
          !Array.isArray(value.items) ||
          !(value.nextCursor === null || typeof value.nextCursor === "string")
        )
          throw new Error("invalid_response");
        items.push(...value.items);
        after = value.nextCursor;
        if (after && seen.has(after)) throw new Error("invalid_cursor");
        if (after) seen.add(after);
      } while (after);
      return items;
    };
    void (async () => {
      try {
        const results = await Promise.allSettled([
          all<DraftSummary>("/drafts?scope=all"),
          all<PublicationSummary>("/publications"),
          all<Program>("/programs"),
          all<{ actorId: string; label: string }>("/members"),
        ]);
        const [drafts, publications, programs, members] = results.map(
          (result) => {
            if (result.status === "rejected") throw result.reason;
            return result.value;
          },
        ) as [
          DraftSummary[],
          PublicationSummary[],
          Program[],
          { actorId: string; label: string }[],
        ];
        if (
          drafts.some(
            (draft) =>
              !api.validAccess(draft.access) ||
              !draft.id ||
              !draft.graphicId ||
              !Number.isSafeInteger(draft.revision),
          ) ||
          programs.some((program) => program.workspaceId !== api.workspace)
        )
          throw new Error("invalid_response");
        const themeCatalogs = await Promise.all(
          programs.map((program) =>
            readGraphicThemeCatalog(api, program.id, abort.signal),
          ),
        );
        const themes = themeCatalogs.flatMap((value) => value.catalog.versions);
        if (!abort.signal.aborted && api.allowed())
          setData({
            drafts,
            publications,
            programs,
            members,
            themes,
            themeCatalogs,
          });
      } catch (reason) {
        if (!abort.signal.aborted) setError(messageFor(reason));
      }
    })();
    return () => abort.abort();
  }, [api, attempt]);
  useEffect(() => {
    const refresh = () => setAttempt((value) => value + 1);
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, []);
  const allRows: Row[] = useMemo(
    () =>
      data?.drafts.map((summary) => {
        const publication = data.publications.find(
          (value) => value.graphicId === summary.graphicId,
        );
        return {
          id: summary.id,
          summary,
          publication,
          displayTheme: defaultGraphicTheme(
            graphicThemeChoices(summary, data.themeCatalogs),
          ),
          title: summary.metadata.title,
          program:
            summary.metadata.programIds
              .map(
                (id) =>
                  data.programs.find((program) => program.id === id)?.title ??
                  id,
              )
              .join(" · ") || "미지정",
          status: publication ? "팀 게시" : "작성 중",
          owner: summary.access.ownerActorId
            ? (data.members.find(
                (member) => member.actorId === summary.access.ownerActorId,
              )?.label ?? summary.access.ownerActorId)
            : "워크스페이스",
          date: new Date(summary.updatedAt).toLocaleString(formatLocale()),
          detail: "",
          variant: 0,
        };
      }) ?? [],
    [data],
  );
  const packageRowCount = useMemo(
    () => allRows.filter((row) => isShowPackageAssetId(row.id)).length,
    [allRows],
  );
  const manualRowCount = allRows.length - packageRowCount;
  const rows = useMemo(
    () =>
      allRows.filter((row) =>
        filter.libraryTier === "show-package"
          ? isShowPackageAssetId(row.id)
          : !isShowPackageAssetId(row.id),
      ),
    [allRows, filter.libraryTier],
  );
  const selected = allRows.find((row) => row.id === selectedId);
  const select = (id = "") =>
    void navigate({
      to: "/graphics/",
      search: {
        ...Object.fromEntries(
          Array.from(params).filter(
            ([key]) => !["source", "resource", "revision"].includes(key),
          ),
        ),
        workspace: api.workspace,
        item: id,
      },
      replace: true,
      resetScroll: false,
    });
  const restoreFocus = () =>
    root.current
      ?.querySelector<HTMLElement>(
        `[data-resource-id="${CSS.escape(selectedId)}"]`,
      )
      ?.focus({ preventScroll: true });
  const update = (part: Partial<View>) =>
    setFilter((before) => ({
      ...before,
      ...part,
      pagination: { ...before.pagination, pageIndex: 0 },
    }));
  const reset = () => update({ query: "", program: "all", status: "all" });
  const activeFilter =
    !!filter.query || filter.program !== "all" || filter.status !== "all";
  const revealedFilter = useRef("");
  useEffect(() => {
    const item = allRows.find((row) => row.id === selectedId);
    if (!item || revealedFilter.current === selectedId) return;
    revealedFilter.current = selectedId;
    const itemTier = isShowPackageAssetId(item.id) ? "show-package" : "manual";
    setFilter((before) =>
      before.libraryTier !== itemTier ||
      (before.query &&
        !`${item.title} ${item.program} ${item.owner}`
          .toLowerCase()
          .includes(before.query.trim().toLowerCase())) ||
      (before.program !== "all" && before.program !== item.program) ||
      (before.status !== "all" && before.status !== item.status)
        ? {
            ...before,
            libraryTier: itemTier,
            query: "",
            program: "all",
            status: "all",
            pagination: { ...before.pagination, pageIndex: 0 },
          }
        : before,
    );
  }, [selectedId, allRows]);
  const columns: Column[] = [
    {
      id: "archive",
      get label() {
        return tr("보관");
      },
      width: 52,
      render: (item) => (
        <ResourceArchiveAction
          kind="graphic"
          id={item.id}
          title={item.title}
          changed={() => {
            select();
            setAttempt((a) => a + 1);
          }}
        />
      ),
    },
    {
      id: "name",
      get label() {
        return tr("이름");
      },
      width: 230,
      render: (item) => (
        <button
          type="button"
          className="table-title"
          data-resource-id={item.id}
          aria-label={item.title}
          aria-pressed={selectedId === item.id}
          onClick={() => select(item.id)}
        >
          <span className="table-thumbnail">
            <GraphicSourcePreview
              id={item.id}
              title={item.title}
              theme={(item as Row).displayTheme}
              resources={resources}
            />
          </span>
          <strong>{item.title}</strong>
        </button>
      ),
    },
    {
      id: "program",
      get label() {
        return tr("프로그램");
      },
      width: 106,
      render: (item) => item.program,
    },
    {
      id: "owner",
      get label() {
        return tr("담당자");
      },
      width: 76,
      render: (item) => item.owner,
    },
    {
      id: "status",
      get label() {
        return tr("상태");
      },
      width: 96,
      render: (item) => <span className="status">{item.status}</span>,
    },
    {
      id: "sharing",
      get label() {
        return tr("공유·소통");
      },
      width: 160,
      render: (item) => (
        <GraphicIndicators
          row={item as Row}
          refresh={attempt}
          global={isGlobal(item as Row)}
        />
      ),
    },
    {
      id: "changed",
      get label() {
        return tr("최근 변경");
      },
      width: 106,
      render: (item) => item.date,
    },
    {
      id: "open",
      get label() {
        return tr("편집");
      },
      width: 44,
      render: (item) => (
        <ResourceEditAction
          label={canDesign ? tr("그래픽 에디터 열기") : tr("그래픽 연결 정보")}
        >
          <Link
            to="/graphics/$graphicId/edit"
            params={{ graphicId: item.id }}
            search={{ workspace: api.workspace }}
          >
            <Pencil size={15} />
          </Link>
        </ResourceEditAction>
      ),
    },
  ];
  const model = useCollectionTableSurface({
    items: rows,
    customColumns: columns,
    filter: { ...filter, archive: "active", ...emptyDateFilter },
    sorting: filter.sorting,
    pagination: filter.pagination,
    onSortingChange: (value) =>
      setFilter((before) => ({
        ...before,
        sorting: typeof value === "function" ? value(before.sorting) : value,
      })),
    onPaginationChange: (value) =>
      setFilter((before) => ({
        ...before,
        pagination:
          typeof value === "function" ? value(before.pagination) : value,
      })),
  });
  const shown = model.table
    .getRowModel()
    .rows.map((row) => row.original as Row);
  const filtered = model.table.getFilteredRowModel().rows;
  const table = model.table;
  const lastPage = Math.max(0, table.getPageCount() - 1);
  useEffect(() => {
    if (filter.pagination.pageIndex > lastPage) table.setPageIndex(lastPage);
  }, [table, lastPage, filter.pagination.pageIndex]);
  const revealedPage = useRef("");
  useEffect(() => {
    if (!rows.length || revealedPage.current === selectedId) return;
    const index = table
      .getPrePaginatedRowModel()
      .rows.findIndex((row) => row.id === selectedId);
    if (index >= 0) {
      revealedPage.current = selectedId;
      table.setPageIndex(Math.floor(index / filter.pagination.pageSize));
    }
  }, [table, selectedId, rows, filter.pagination.pageSize]);
  const finishCreation = async (
    value: DraftRecord | null,
    binding?: { designId: string; slotId: string },
  ) => {
    if (!value)
      throw new Error(
        writer.snapshot().error || "생성 결과를 확인하지 못했습니다.",
      );
    await navigate({
      to: `/graphics/${encodeURIComponent(value.draft.id)}/edit/`,
      search: {
        workspace: api.workspace,
        ...(binding
          ? {
              theme: binding.designId,
              slot: binding.slotId,
            }
          : {}),
      },
      replace: true,
    });
  };
  const create = async (value: Readonly<CreationDraft>) => {
    const selectedSlot = data?.programs
      .find((program) => program.id === value.program)
      ?.slots?.find((slot) => slot.id === value.slot);
    const draft = emptyStaticEditorDraft(
      api.workspace,
      value.name,
      value.program,
      selectedSlot,
    );
    let designBinding:
      | {
          programId: string;
          designId: string;
          slotId: string;
          expectedRevision: number;
        }
      | undefined;
    if (value.theme) {
      if (
        !data?.themes.some(
          (theme) =>
            theme.id === value.theme && theme.programId === value.program,
        )
      )
        throw new Error("선택한 테마를 다시 확인하세요.");
      const catalog = await api.request<ProgramDesignCatalog>(
        `/programs/${encodeURIComponent(value.program)}/designs`,
      );
      const design = catalog.versions
        .map((item) => programDesignVersionSchema.parse(item))
        .find((item) => item.id === value.theme);
      if (!design) throw new Error("선택한 테마를 다시 확인하세요.");
      designBinding = {
        programId: value.program,
        designId: value.theme,
        slotId: value.slot,
        expectedRevision: design.revision,
      };
    }
    await finishCreation(
      await writer.execute("draft.create", "/drafts", "POST", {
        draft,
        access: { scope: "workspace" },
        ...(designBinding ? { designBinding } : {}),
      }),
      designBinding,
    );
  };
  return (
    <div className="page collection-page" ref={root} tabIndex={-1}>
      <div className="page-heading">
        <div>
          <div className="eyebrow">{page.group}</div>
          <h1>
            {page.title}
            <span className="title-count">{rows.length}</span>
          </h1>
          <p>{page.description}</p>
        </div>
        {canDesign && (
          <Button
            disabled={!data || !!error}
            onClick={() =>
              void navigate({
                to: "/graphics/",
                search: {
                  ...Object.fromEntries(params),
                  workspace: api.workspace,
                  create: "graphic",
                },
                resetScroll: false,
              })
            }
          >
            <Plus size={16} />
            {tr("새 그래픽")}
          </Button>
        )}
      </div>
      <ArchiveNavigation
        kind="graphic"
        changed={() => setAttempt((a) => a + 1)}
      />
      {(packageRowCount > 0 || filter.libraryTier === "show-package") && (
        <div
          className="collection-tier-tabs"
          role="tablist"
          aria-label={tr("자산 계층 구분")}
        >
          <Button
            type="button"
            variant={filter.libraryTier === "manual" ? "default" : "outline"}
            size="sm"
            role="tab"
            aria-selected={filter.libraryTier === "manual"}
            onClick={() => update({ libraryTier: "manual" })}
          >
            {tr("직접 만든 그래픽")} ({manualRowCount})
          </Button>
          <Button
            type="button"
            variant={
              filter.libraryTier === "show-package" ? "default" : "outline"
            }
            size="sm"
            role="tab"
            aria-selected={filter.libraryTier === "show-package"}
            onClick={() => update({ libraryTier: "show-package" })}
          >
            {tr("쇼 빌더 패키지")} ({packageRowCount})
          </Button>
        </div>
      )}
      <div className="collection-toolbar">
        <div className="search-field">
          <Search size={17} />
          <Input
            aria-label={tr("목록 검색")}
            placeholder={tr("검색")}
            value={filter.query}
            onChange={(event) => update({ query: event.target.value })}
          />
          {filter.query && (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={tr("검색 지우기")}
              onClick={() => update({ query: "" })}
            >
              <X size={14} />
            </Button>
          )}
        </div>
        <select
          aria-label={tr("프로그램 필터")}
          value={filter.program}
          onChange={(event) => update({ program: event.target.value })}
        >
          <option value="all">{tr("모든 프로그램")}</option>
          {[...new Set(rows.map((row) => row.program))].map((title) => (
            <option key={title}>{title}</option>
          ))}
        </select>
        <select
          aria-label={tr("상태 필터")}
          value={filter.status}
          onChange={(event) => update({ status: event.target.value })}
        >
          <option value="all">{tr("모든 상태")}</option>
          {[...new Set(rows.map((row) => row.status))].map((status) => (
            <option key={status} value={status}>
              {tr(status)}
            </option>
          ))}
        </select>
        <div className="view-controls">
          {filter.view === "grid" && (
            <Button
              variant="ghost"
              size="icon"
              aria-label={tr("정렬 순서 변경")}
              aria-pressed={!!filter.sorting[0]?.desc}
              onClick={() =>
                model.table.setSorting([
                  { id: "name", desc: !filter.sorting[0]?.desc },
                ])
              }
            >
              <ArrowUpDown size={17} />
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon"
            aria-label={tr("목록 보기")}
            aria-pressed={filter.view === "list"}
            onClick={() => update({ view: "list" })}
          >
            <List size={17} />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label={tr("카드 보기")}
            aria-pressed={filter.view === "grid"}
            onClick={() => update({ view: "grid" })}
          >
            <LayoutGrid size={17} />
          </Button>
        </div>
      </div>
      <div className="results-caption">
        <span>
          {filtered.length}
          {tr("개 항목")}
          {activeFilter && tr(" · 필터 적용됨")}
        </span>
        {activeFilter ? (
          <Button variant="ghost" size="sm" onClick={reset}>
            {tr("필터 초기화")}
            <X size={13} />
          </Button>
        ) : (
          <span>
            {api.session
              .snapshot()
              .access?.workspaces.find(
                (workspace) => workspace.id === api.workspace,
              )?.name ?? ""}
          </span>
        )}
      </div>
      {error && (
        <p role="alert" className="inline-notice">
          {tr(error)}
          <Button
            variant="outline"
            onClick={() => setAttempt((value) => value + 1)}
          >
            {tr("다시 불러오기")}
          </Button>
        </p>
      )}
      <GraphicFontProvider families={fonts.families}>
        <GraphicImageSourceProvider api={api}>
          <div className="collection-content with-resource-detail">
            <div className="collection-results">
              {!data ? (
                <div className="panel">
                  <p role="status">{tr("그래픽 원본 목록을 여는 중입니다.")}</p>
                </div>
              ) : !shown.length ? (
                <div className="panel">
                  <div className="empty-state">
                    <h3>
                      {activeFilter
                        ? tr("검색 결과가 없습니다")
                        : tr("아직 등록된 항목이 없습니다")}
                    </h3>
                    {activeFilter && (
                      <Button variant="outline" onClick={reset}>
                        {tr("필터 초기화")}
                      </Button>
                    )}
                  </div>
                </div>
              ) : filter.view === "grid" ? (
                <div className="resource-grid visual-grid">
                  {shown.map((row) => (
                    <div className="resource-card-wrapper" key={row.id}>
                      <button
                        type="button"
                        className="resource-card"
                        data-resource-id={row.id}
                        aria-pressed={selectedId === row.id}
                        onClick={() => select(row.id)}
                      >
                        <GraphicSourcePreview
                          id={row.id}
                          title={row.title}
                          theme={row.displayTheme}
                          resources={resources}
                        />
                        <div className="resource-card-body">
                          <div className="resource-card-heading">
                            <strong>{row.title}</strong>
                            <ChevronRight size={16} />
                          </div>
                          <p>
                            {row.program}
                            <span>·</span>
                            {row.owner}
                          </p>
                          <div className="resource-card-meta">
                            <span className="status">{row.status}</span>
                            <small>{row.date}</small>
                          </div>
                          <GraphicIndicators
                            row={row}
                            refresh={attempt}
                            global={isGlobal(row)}
                          />
                        </div>
                      </button>
                      <ResourceEditAction
                        card
                        label={
                          canDesign
                            ? tr("그래픽 에디터 열기")
                            : tr("그래픽 연결 정보")
                        }
                      >
                        <Link
                          to="/graphics/$graphicId/edit"
                          params={{ graphicId: row.id }}
                          search={{ workspace: api.workspace }}
                        >
                          <Pencil size={15} />
                        </Link>
                      </ResourceEditAction>
                    </div>
                  ))}
                </div>
              ) : (
                <CollectionTableSurface
                  model={model}
                  label={page.title}
                  selectedId={selectedId}
                />
              )}
              <CollectionPaginationSurface model={model} label={page.title} />
            </div>
            {params.get("source") === "publication" ? (
              <GraphicPublicationDetail
                key={`${identity}:${params.get("resource")}:${params.get("revision")}`}
                id={params.get("resource") ?? ""}
                revision={Number(params.get("revision"))}
                close={() => {
                  const next = new URLSearchParams(params);
                  for (const key of ["source", "resource", "revision"])
                    next.delete(key);
                  void navigate({
                    to: "/graphics/",
                    search: Object.fromEntries(next),
                    replace: true,
                  });
                }}
                restoreFocus={restoreFocus}
              />
            ) : (
              <GraphicResourceDetail
                key={selectedId || "empty"}
                api={api}
                themeCatalogs={data?.themeCatalogs ?? []}
                summary={selected?.summary}
                publication={selected?.publication}
                resources={resources}
                onClose={() => select()}
                onRestoreFocus={restoreFocus}
                onChanged={() => setAttempt((value) => value + 1)}
              />
            )}
          </div>
        </GraphicImageSourceProvider>
      </GraphicFontProvider>
      {creating && canDesign && data && (
        <ResourceCreationDialogSurface
          kind="graphic"
          draftKey={`${identity}:${params.get("program") ?? ""}:${params.get("theme") ?? ""}:${params.get("slot") ?? ""}`}
          programs={data.programs.map((program) => ({
            ...program,
            slots: program.slots ?? [],
          }))}
          themes={data.themes.map((theme) => ({
            id: theme.id,
            programId: theme.programId,
            name: theme.title,
          }))}
          programId={params.get("program") ?? ""}
          themeId={params.get("theme") ?? ""}
          slotId={params.get("slot") ?? ""}
          close={() => {
            const next = new URLSearchParams(params);
            next.delete("create");
            void navigate({
              to: "/graphics/",
              search: { ...Object.fromEntries(next), workspace: api.workspace },
              replace: true,
              resetScroll: false,
            });
          }}
          disabled={!canDesign}
          recovery={
            command.pending?.uncertain
              ? {
                  label:
                    command.recovery === "retry"
                      ? "같은 요청 재시도"
                      : "결과 확인",
                  busy: command.busy,
                  onRecover: async () => {
                    const pendingBody = command.pending?.body as
                      | { designBinding?: { designId: string; slotId: string } }
                      | undefined;
                    await finishCreation(
                      await (command.recovery === "retry"
                        ? writer.retry()
                        : writer.recover()),
                      pendingBody?.designBinding,
                    );
                  },
                }
              : undefined
          }
          error={
            command.error ? <p role="alert">{command.error}</p> : undefined
          }
          onCreateError={(reason) =>
            setError(
              reason instanceof Error ? reason.message : messageFor(reason),
            )
          }
          onCreate={create}
        />
      )}
    </div>
  );
}

function GraphicIndicators({
  row,
  refresh,
  global,
}: {
  row: Row;
  refresh: number;
  global: boolean;
}) {
  useLocale();
  const api = useWorkspaceApi();
  const [metadata, setMetadata] = useState<{
    description: string | null;
    count: number | null;
    unread: boolean;
    finished: boolean;
  }>({ description: null, count: null, unread: false, finished: false });
  // biome-ignore lint/correctness/useExhaustiveDependencies: Description revisions are separate from the draft; refresh after a detail save.
  useEffect(() => {
    const abort = new AbortController();
    setMetadata({
      description: null,
      count: null,
      unread: false,
      finished: false,
    });
    const target = `targetKind=graphic&targetId=${encodeURIComponent(row.summary.graphicId)}`;
    const readThreads = async () => {
      const ids = new Set<string>(),
        cursors = new Set<string>();
      let before: string | null = null;
      do {
        const page: Page<ThreadSummary> = await api.request(
          `/communication/threads?${target}${before ? `&before=${encodeURIComponent(before)}` : ""}`,
          { signal: abort.signal },
        );
        for (const thread of page.items) {
          if (
            thread.target.kind !== "graphic" ||
            thread.target.id !== row.summary.graphicId ||
            ids.has(thread.id)
          )
            throw Error("invalid_resource_threads");
          ids.add(thread.id);
        }
        before = page.nextCursor;
        if (before && cursors.has(before)) throw Error("invalid_cursor");
        if (before) cursors.add(before);
      } while (before);
      return ids.size;
    };
    void Promise.allSettled([
      api
        .request(`/drafts/${encodeURIComponent(row.id)}/resource-info`, {
          signal: abort.signal,
        })
        .then(readGraphicResourceInfo),
      readThreads(),
      api.request<Page<NotificationItem>>(
        `/communication/notifications?${target}&unread=true`,
        { signal: abort.signal },
      ),
    ]).then(([info, threads, notifications]) => {
      if (abort.signal.aborted || !api.allowed()) return;
      const unread =
        notifications.status === "fulfilled" &&
        notifications.value.items.some(
          (item) =>
            !item.read &&
            item.thread?.target.kind === "graphic" &&
            item.thread.target.id === row.summary.graphicId,
        );
      setMetadata({
        description:
          info.status === "fulfilled" ? info.value.description : null,
        count: threads.status === "fulfilled" ? threads.value : null,
        unread,
        finished: true,
      });
    });
    return () => abort.abort();
  }, [api, row.id, row.summary.graphicId, refresh]);
  const Icon = global ? Globe : row.publication ? Users : LockKeyhole;
  const scopeLabel = global
    ? "전체 공유"
    : row.publication
      ? "워크스페이스 공유"
      : "게시 전";
  return (
    <div className="resource-indicators">
      <span title={tr("공유 범위: {{value0}}", { value0: scopeLabel })}>
        <Icon size={13} aria-hidden="true" />
        {scopeLabel}
      </span>
      <span
        title={metadata.description ?? tr("설명 확인 중 또는 자료 확인 필요")}
      >
        <FileText size={13} aria-hidden="true" />
        {metadata.description === null
          ? metadata.finished
            ? tr("설명 확인 필요")
            : tr("설명 확인 중")
          : metadata.description
            ? tr("설명")
            : tr("설명 없음")}
      </span>
      <span
        title={
          metadata.count === null
            ? tr("관련 소통 확인 중 또는 자료 확인 필요")
            : tr("관련 소통 {{value0}}건", { value0: metadata.count })
        }
      >
        <MessageSquare size={13} aria-hidden="true" />
        <span className="sr-only">{tr("관련 소통")}</span>
        {metadata.count ??
          (metadata.finished ? tr("확인 필요") : tr("확인 중"))}
      </span>
      {metadata.unread && (
        <span className="resource-unread" title={tr("새 알림 있음")}>
          <Bell size={12} aria-hidden="true" />
          <span className="sr-only">{tr("새 알림 있음")}</span>
        </span>
      )}
    </div>
  );
}

function GraphicSourcePreview({
  id,
  title,
  resources,
  theme,
}: {
  id: string;
  title: string;
  resources: StaticEditorResources;
  theme?: GraphicThemeChoice;
}) {
  useLocale();
  const api = useWorkspaceApi();
  const [document, setDocument] = useState<GraphicDocument | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    setDocument(null);
    setError("");
    if (theme) return;
    void (async () => {
      try {
        const record = api.record(
          await api.request<DraftRecord>(`/drafts/${encodeURIComponent(id)}`, {
            signal: abort.signal,
          }),
        );
        if (record.draft.id !== id || record.archived)
          throw new Error("invalid_response");
        const source = staticEditorSourceForDraft(record.draft, {
          fonts: record.draft.editorSource
            ? []
            : await resources.trustedFonts(record.draft.scene),
        });
        if (!abort.signal.aborted)
          setDocument(
            staticEditorDocumentForDraft(
              record.draft,
              source,
            ) as GraphicDocument,
          );
      } catch (reason) {
        if (!abort.signal.aborted)
          setError(
            reason instanceof Error ? reason.message : messageFor(reason),
          );
      }
    })();
    return () => abort.abort();
  }, [api, id, resources, theme]);
  if (theme)
    return (
      <div
        className="graphic-default-theme-preview"
        data-theme-preview={theme.id}
        title={theme.label}
      >
        <ThemePublicationPreview
          key={theme.id}
          api={api}
          mapping={theme.mapping}
          interactive={false}
        />
      </div>
    );
  return (
    <div className="graphic-document-preview">
      {document ? (
        <GraphicArtwork document={document} title={title} />
      ) : (
        <span role="status" title={error}>
          {error ? tr("미리보기 자료 확인 필요") : tr("미리보기 준비 중")}
        </span>
      )}
    </div>
  );
}
