import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import type { PaginationState, SortingState } from "@tanstack/react-table";
import {
  ArrowLeft,
  ArrowUpDown,
  ArrowUpRight,
  Check,
  ChevronRight,
  LayoutGrid,
  List,
  LockKeyhole,
  Plus,
  Search,
  X,
} from "lucide-react";
import {
  type FormEvent,
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { BasicInfoDialog } from "../components/BasicInfoDialog";
import { BroadcastDateFilter } from "../components/BroadcastDateFilter";
import {
  canEditBasicInfo,
  type EditableCollection,
} from "../components/basic-info";
import {
  cueSchedule,
  type DateFilter,
  emptyDateFilter,
  projectScheduleLabel,
  validBroadcastDate,
} from "../components/broadcast-date";
import { Empty, GraphicPreview, PageLink, Status } from "../components/ui";
import { Button } from "../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { FontLibrary } from "../features/assets/FontLibrary";
import { ImageUploadDialog } from "../features/assets/ImageUploadDialog";
import { useImageAssets } from "../features/assets/image-assets";
import { imageBytes } from "../features/assets/image-quality";
import {
  bundleHtmlDocument,
  bundlePreviewDocument,
} from "../features/cuesheet/cue-library";
import { referenceGraphicPreview } from "../features/graphic-editor/graphic-theme-preview";
import {
  CollectionActions,
  type ManageHandler,
} from "../features/library/CollectionActions";
import { CollectionManageDialog } from "../features/library/CollectionManageDialog";
import {
  CollectionPagination,
  CollectionTable,
  matchesFilters,
  useCollectionTable,
} from "../features/library/CollectionTable";
import {
  type ArchiveFilter,
  archiveIssue,
  isManagedCollection,
  type ManagementAction,
} from "../features/library/collection-management";
import {
  ResourceConversation,
  ResourceDetail,
  ResourceIndicators,
} from "../features/library/ResourceDetail";
import { ResourceEditorAction } from "../features/library/ResourceEditorAction";
import { useResourceInfo } from "../features/library/resources";
import { ProgramInfoFields } from "../features/program/ProgramInfoFields";
import {
  collectionItems,
  makeCue,
  newId,
  programPath,
  usePrograms,
} from "../features/program/program-data";
import { tr, useLocale } from "../i18n";
import {
  allowed,
  defaultMenu,
  type Item,
  type PageDef,
  pageById,
  pages,
  roleNames,
  workspaces,
} from "../model";
import { useMock } from "../state";
import { NavigationPageMap, NavigationPreferences } from "./NavigationPages";

const PlayoutDetail = lazy(() =>
  import("../features/playout/PlayoutDetail").then((module) => ({
    default: module.PlayoutDetail,
  })),
);
const ProjectCreationDialog = lazy(() =>
  import("./ProjectCreationDialog").then((module) => ({
    default: module.ProjectCreationDialog,
  })),
);
const CueDetail = lazy(() =>
  import("../features/cuesheet/CueDetail").then((module) => ({
    default: module.CueDetail,
  })),
);
const CommunicationPage = lazy(() =>
  import("../features/communication/CommunicationPage").then((module) => ({
    default: module.CommunicationPage,
  })),
);
const AiManagement = lazy(() =>
  import("../features/ai/AiManagement").then((module) => ({
    default: module.AiManagement,
  })),
);

type Filters = DateFilter & {
  archive: ArchiveFilter;
  query: string;
  program: string;
  status: string;
  view: "list" | "grid";
  sorting: SortingState;
  pagination: PaginationState;
};
const filters = new Map<string, Filters>();
const additions = new Map<string, Item[]>();

export function Destination({ page }: { page: PageDef }) {
  useLocale();
  const imageAssets = useImageAssets();
  const { person, workspace } = useMock();
  const { data } = usePrograms();
  const search = useLocation({ select: (location) => location.searchStr });
  if (!allowed(page, person)) return <Missing denied />;
  if (["ai-settings", "ai-models", "api-keys"].includes(page.id))
    return (
      <Suspense
        fallback={<p className="page">{tr("AI 설정을 여는 중입니다.")}</p>}
      >
        <AiManagement
          key={`${person.id}:${workspace.id}:${page.id}`}
          page={page}
        />
      </Suspense>
    );
  if (page.id === "all-pages") return <PageMap />;
  if (page.id === "preferences") return <Preferences />;
  if (page.id === "workspaces") return <Workspaces />;
  if (page.id === "fonts")
    return <FontLibrary key={`${person.id}:${workspace.id}`} />;
  if (page.id === "communication") {
    const params = new URLSearchParams(search);
    const resourcePageId = params.get("resourcePage");
    const resourceId = params.get("resource");
    if (resourcePageId === "cuesheets" && resourceId) {
      if (!allowed(pageById("cuesheets"), person)) return <Missing denied />;
      if (!data.cues.some((c) => c.id === resourceId)) return <Missing />;
      return (
        <Suspense
          fallback={<p className="page">{tr("소통을 여는 중입니다.")}</p>}
        >
          <CommunicationPage />
        </Suspense>
      );
    }
    if (resourcePageId && resourceId) {
      const resourcePage = pages.find(
        (candidate) =>
          candidate.id === resourcePageId && candidate.kind === "visual",
      );
      if (!resourcePage || !allowed(resourcePage, person))
        return <Missing denied />;
      const item = (
        resourcePage.id === "images"
          ? imageAssets.items
          : resourcePage.id === "graphics"
            ? data.graphics
            : resourcePage.id === "grids"
              ? data.grids
              : collectionItems(data, resourcePage, workspace.id, person)
      ).find((candidate) => candidate.id === resourceId);
      if (!item) return <Missing />;
      return (
        <ResourceConversation
          key={`${person.id}:${workspace.id}:${resourcePage.id}:${item.id}`}
          page={resourcePage}
          item={item}
        />
      );
    }
    return (
      <Suspense
        fallback={<p className="page">{tr("소통을 여는 중입니다.")}</p>}
      >
        <CommunicationPage />
      </Suspense>
    );
  }
  return (
    <Collection key={`${person.id}:${workspace.id}:${page.id}`} page={page} />
  );
}

function Collection({ page }: { page: PageDef }) {
  useLocale();
  const imageAssets = useImageAssets();
  const navigate = useNavigate();
  const { data, update: updatePrograms, canDesign } = usePrograms();
  const searchStr = useLocation({ select: (l) => l.searchStr });
  const params = new URLSearchParams(searchStr);
  const fromDashboard = params.get("fromDashboard");
  const linkedProgram = data.programs.find(
    (p) => p.id === params.get("program"),
  );
  const cuePage = page.id === "cuesheets";
  const projectPage = page.id === "playout";
  const listOnly = cuePage || page.id === "programs";
  const visual = page.kind === "visual";
  const persistentDetail = [
    "graphics",
    "html",
    "bundles",
    "images",
    "grids",
  ].includes(page.id);
  const detailed = visual || cuePage || projectPage;
  const resourceInfo = useResourceInfo(page);
  const selectedResourceId = params.get(projectPage ? "project" : "item");
  const collectionRoot = useRef<HTMLDivElement>(null);
  const { person, workspace, readNotifications, markNotificationRead } =
    useMock();
  const linkedCue =
    page.id === "playout" && allowed(pageById("cuesheets"), person)
      ? data.cues.find((cue) => cue.id === params.get("cue"))
      : undefined;
  const returnProject = allowed(pageById("playout"), person)
    ? data.projects.find((project) => project.id === params.get("fromProject"))
    : undefined;
  const key = `${person.id}:${workspace.id}:${page.id}`;
  const initial: Filters = {
    query: "",
    program: linkedProgram?.title ?? "all",
    status: "all",
    ...emptyDateFilter,
    archive: "active",
    view: visual ? "grid" : "list",
    sorting: [],
    pagination: { pageIndex: 0, pageSize: 10 },
  };
  const [filter, setFilter] = useState<Filters>(() => {
    const stored = filters.get(key);
    const saved =
      linkedProgram && stored?.program !== linkedProgram.title
        ? initial
        : (stored ?? initial);
    const target = collectionItems(data, page, workspace.id, person).find(
      (item) => item.id === selectedResourceId,
    );
    // A direct link must reveal its target; compatible saved filters remain intact.
    return target && !matchesFilters(target, saved)
      ? {
          ...saved,
          query: "",
          program: "all",
          status: "all",
          ...emptyDateFilter,
          archive: target.archivedAt ? "archived" : "active",
          pagination: { ...saved.pagination, pageIndex: 0 },
        }
      : saved;
  });
  const view = listOnly ? "list" : filter.view;
  const [extra, setExtra] = useState(() => additions.get(key) ?? []);
  const [localSelected, setSelected] = useState<Item | null>(() =>
    detailed
      ? null
      : (collectionItems(data, page, workspace.id, person).find(
          (item) => item.id === selectedResourceId,
        ) ?? null),
  );
  const detailOpener = useRef<HTMLElement | null>(null);
  const createOpener = useRef<HTMLButtonElement>(null);
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState("");
  const [createDate, setCreateDate] = useState("");
  const [createTime, setCreateTime] = useState("");
  const invalidCreateDate = !!createDate && !validBroadcastDate(createDate);
  const [createProgram, setCreateProgram] = useState(
    linkedProgram?.title ?? data.programs[0]?.title ?? "미지정",
  );
  const [notice, setNotice] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const editOpener = useRef<HTMLButtonElement | null>(null);
  const [management, setManagement] = useState<{
    id: string;
    action: ManagementAction;
  } | null>(null);
  const manageOpener = useRef<HTMLButtonElement | null>(null);
  const canManage =
    isManagedCollection(page.id) && canEditBasicInfo(page.id, person);
  const startManage: ManageHandler = (action, item, opener) => {
    manageOpener.current = opener;
    setManagement({ id: item.id, action });
  };
  const editItem = (item: Item, opener: HTMLButtonElement | null) => {
    editOpener.current = opener;
    setEditingId(item.id);
  };
  const archiveReason = (item: Item) =>
    isManagedCollection(page.id) ? archiveIssue(data, page.id, item.id) : null;
  const duplicateProgram =
    page.id === "programs" &&
    data.programs.some((p) => p.title === title.trim());
  const domainItems =
    page.id === "images"
      ? imageAssets.items
      : page.id === "programs"
        ? data.programs
        : page.id === "graphics"
          ? data.graphics
          : page.id === "cuesheets"
            ? data.cues
            : page.id === "grids"
              ? data.grids
              : projectPage
                ? data.projects
                : null;
  const items = useMemo(
    () =>
      (
        domainItems ?? [
          ...extra,
          ...collectionItems(data, page, workspace.id, person),
        ]
      ).map((item) =>
        readNotifications.includes(item.id) && item.status === "안 읽음"
          ? { ...item, status: "읽음" }
          : item,
      ),
    [domainItems, extra, page, workspace.id, person, readNotifications, data],
  );
  const selected = items.find((item) => item.id === localSelected?.id) ?? null;
  useEffect(() => {
    if (
      page.id === "communication" &&
      selected &&
      !readNotifications.includes(selected.id)
    )
      markNotificationRead(selected.id);
  }, [page.id, selected, readNotifications, markNotificationRead]);
  const newItem = params.get("newItem");
  useEffect(() => {
    if (newItem)
      setFilter((current) => ({
        ...current,
        query: "",
        program: "all",
        status: "all",
        ...emptyDateFilter,
        archive: "active",
        pagination: { ...current.pagination, pageIndex: 0 },
      }));
  }, [newItem]);
  const linkedProgramTitle = linkedProgram?.title;
  const priorProgram = useRef(linkedProgramTitle);
  useEffect(() => {
    if (priorProgram.current === linkedProgramTitle) return;
    priorProgram.current = linkedProgramTitle;
    if (linkedProgramTitle)
      setFilter((current) => ({
        ...current,
        query: "",
        program: linkedProgramTitle,
        status: "all",
        ...emptyDateFilter,
        archive: "active",
        pagination: { ...current.pagination, pageIndex: 0 },
      }));
  }, [linkedProgramTitle]);
  useEffect(() => {
    filters.set(key, filter);
  }, [key, filter]);
  useEffect(() => {
    additions.set(key, extra);
  }, [key, extra]);
  const update = (part: Partial<Filters>) =>
    setFilter((f) => ({
      ...f,
      ...part,
      pagination:
        "query" in part ||
        "program" in part ||
        "status" in part ||
        "dateFrom" in part ||
        "dateTo" in part ||
        "undated" in part ||
        "archive" in part
          ? { ...f.pagination, pageIndex: 0 }
          : f.pagination,
    }));
  const model = useCollectionTable({
    page,
    items,
    selectedId: selectedResourceId,
    getInfo: resourceInfo.get,
    onSelect: (item) => select(item),
    onEdit: canEditBasicInfo(page.id, person) ? editItem : undefined,
    onManage: canManage ? startManage : undefined,
    archiveReason,
    filter,
    sorting: filter.sorting,
    pagination: filter.pagination,
    onSortingChange: (next) =>
      setFilter((current) => ({
        ...current,
        sorting: typeof next === "function" ? next(current.sorting) : next,
        pagination: { ...current.pagination, pageIndex: 0 },
      })),
    onPaginationChange: (next) =>
      setFilter((current) => ({
        ...current,
        pagination:
          typeof next === "function" ? next(current.pagination) : next,
      })),
  });
  const { table } = model;
  const filtered = table.getFilteredRowModel().rows;
  const shown = table.getRowModel().rows.map((row) => row.original);
  const resourceSelected = shown.find((item) => item.id === selectedResourceId);
  const revealed = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (revealed.current === selectedResourceId) return;
    if (!selectedResourceId) {
      revealed.current = null;
      return;
    }
    if (!items.some((item) => item.id === selectedResourceId)) return;
    // Creation clears stale filters before revealing the new row in its sorted page.
    if (
      newItem &&
      (filter.query ||
        filter.program !== "all" ||
        filter.status !== "all" ||
        filter.dateFrom ||
        filter.dateTo ||
        filter.undated ||
        filter.archive !== "active")
    )
      return;
    const index = table
      .getPrePaginatedRowModel()
      .rows.findIndex((row) => row.id === selectedResourceId);
    if (index >= 0) {
      revealed.current = selectedResourceId;
      table.setPageIndex(
        Math.floor(index / table.atoms.pagination.get().pageSize),
      );
    }
  }, [
    selectedResourceId,
    table,
    newItem,
    filter.query,
    filter.program,
    filter.status,
    filter.dateFrom,
    filter.dateTo,
    filter.undated,
    filter.archive,
    items,
  ]);
  const lastPage = Math.max(0, table.getPageCount() - 1);
  useEffect(() => {
    if (filter.pagination.pageIndex > lastPage) table.setPageIndex(lastPage);
  }, [filter.pagination.pageIndex, lastPage, table]);
  const selectResource = (id?: string) =>
    void navigate({
      to: page.path,
      search: {
        ...(linkedProgram ? { program: linkedProgram.id } : {}),
        ...(linkedCue ? { cue: linkedCue.id } : {}),
        ...(returnProject ? { fromProject: returnProject.id } : {}),
        ...(fromDashboard ? { fromDashboard } : {}),
        ...(id ? (projectPage ? { project: id } : { item: id }) : {}),
      },
      replace: true,
      resetScroll: false,
    });
  const restoreResourceFocus = () => {
    const opener = collectionRoot.current?.querySelector<HTMLButtonElement>(
      `button[data-resource-id="${CSS.escape(selectedResourceId ?? "")}"]`,
    );
    (
      opener ??
      (detailOpener.current?.isConnected
        ? detailOpener.current
        : collectionRoot.current)
    )?.focus({ preventScroll: true });
  };
  const canCreate = ["graphics", "grids", "html"].includes(page.id)
    ? canDesign
    : !!page.action &&
      person.roles.some(
        (r) =>
          r === "admin" ||
          r === "production" ||
          (r === "editorial" && page.id === "cuesheets") ||
          (r === "design" && page.id === "programs"),
      );
  const activeFilter =
    !!filter.query ||
    filter.program !== "all" ||
    filter.status !== "all" ||
    !!filter.dateFrom ||
    !!filter.dateTo ||
    filter.undated ||
    filter.archive !== "active";
  const reset = () =>
    update({
      query: "",
      program: "all",
      status: "all",
      ...emptyDateFilter,
      archive: "active",
    });
  function select(item: Item) {
    detailOpener.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    if (page.id === "programs") void navigate({ to: programPath(item.id) });
    else if (detailed) selectResource(item.id);
    else {
      setSelected(item);
      selectResource(item.id);
    }
    if (page.id === "communication") {
      markNotificationRead(item.id);
    }
  }
  function create(event: FormEvent) {
    event.preventDefault();
    if (!title.trim() || duplicateProgram || (cuePage && invalidCreateDate))
      return;
    const item: Item = {
      id: newId(),
      title: title.trim(),
      program: page.id === "programs" ? title.trim() : createProgram,
      status: "작성 중",
      owner: person.name,
      date: "방금",
      detail: "이번 목업에서 추가한 목록 항목입니다.",
      variant: 0,
    };
    if (page.id === "programs")
      updatePrograms((draft) => {
        draft.programs.unshift({ ...item, slots: [], defaultTheme: null });
      });
    else if (page.id === "cuesheets")
      updatePrograms((draft) => {
        const cue = makeCue(
          draft,
          draft.programs.find((p) => p.title === createProgram)?.id ?? "",
          item,
        );
        cue.workflow.airDate = cueSchedule(createDate, createTime);
        draft.cues.unshift(cue);
      });
    else setExtra((current) => [item, ...current]);
    setCreating(false);
    setTitle("");
    setCreateDate("");
    setCreateTime("");
    reset();
    setNotice("목업 목록에 추가했습니다.");
  }
  return (
    <div className="page collection-page" ref={collectionRoot} tabIndex={-1}>
      {fromDashboard && (
        <Link
          className="quiet-link"
          to="/dashboard/"
          search={{ item: fromDashboard }}
        >
          <ArrowLeft size={14} />
          {tr("대시보드로 돌아가기")}
        </Link>
      )}
      {returnProject && (
        <Link
          className="quiet-link"
          to="/playout/"
          search={{ project: returnProject.id }}
        >
          <ArrowLeft size={14} />
          {tr("송출 프로젝트로 돌아가기")}
        </Link>
      )}
      {linkedCue && (
        <Link
          className="quiet-link"
          to="/cuesheets/"
          search={{ item: linkedCue.id }}
        >
          <ArrowLeft size={14} />
          {tr("큐시트로 돌아가기")}
        </Link>
      )}
      {linkedProgram && (
        <Link
          className="quiet-link"
          to={programPath(linkedProgram.id)}
          search={{
            tab:
              page.id === "cuesheets"
                ? "cuesheets"
                : page.id === "playout"
                  ? "playout"
                  : "design",
          }}
        >
          <ArrowLeft size={14} />
          {linkedProgram.title}
          {tr(" 프로그램으로")}
        </Link>
      )}
      <div className="page-heading">
        <div>
          <div className="eyebrow">{page.group}</div>
          <h1>
            {page.title}
            <span className="title-count">
              {
                items.filter(
                  (item) =>
                    filter.archive === "all" ||
                    (filter.archive === "archived"
                      ? !!item.archivedAt
                      : !item.archivedAt),
                ).length
              }
            </span>
          </h1>
          <p>
            {page.id === "cuesheets" && person.roles.includes("editorial")
              ? tr("방송 순서와 그래픽 문구를 준비할 큐시트를 찾습니다.")
              : page.description}
          </p>
        </div>
        {projectPage && (
          <Suspense fallback={null}>
            <ProjectCreationDialog
              key={`${linkedProgram?.id ?? ""}:${linkedCue?.id ?? ""}`}
              initialProgramId={linkedProgram?.id}
              initialCueId={linkedCue?.id}
              onCreated={(project) => {
                const keepProgram = linkedProgram?.id === project.programId;
                update({
                  query: "",
                  program: keepProgram ? project.program : "all",
                  status: "all",
                  ...emptyDateFilter,
                  archive: "active",
                });
                setNotice("새 송출 프로젝트를 목업에 추가했습니다.");
                void navigate({
                  to: page.path,
                  search: {
                    ...(keepProgram ? { program: project.programId } : {}),
                    ...(linkedCue ? { cue: linkedCue.id } : {}),
                    project: project.id,
                  },
                  replace: true,
                  resetScroll: false,
                });
              }}
            />
          </Suspense>
        )}
        {page.id === "images" && (
          <ImageUploadDialog
            onCreated={(item) => {
              reset();
              void navigate({
                to: page.path,
                search: { item: item.id },
                replace: true,
                resetScroll: false,
              });
              setNotice("원본 이미지를 목업 세션에 등록했습니다.");
            }}
          />
        )}
        {canCreate && (
          <Button
            ref={createOpener}
            onClick={() =>
              ["graphics", "grids", "html"].includes(page.id)
                ? void navigate({
                    to: page.path,
                    search: {
                      ...Object.fromEntries(params),
                      create:
                        page.id === "graphics"
                          ? "graphic"
                          : page.id === "html"
                            ? "html"
                            : "grid",
                    },
                    resetScroll: false,
                  })
                : setCreating(true)
            }
          >
            <Plus size={16} />
            {page.id === "graphics"
              ? tr("새 그래픽")
              : page.id === "grids"
                ? tr("새 그리드")
                : page.id === "html"
                  ? tr("새 HTML 그래픽")
                  : page.action}
          </Button>
        )}
      </div>
      {page.id === "communication" && (
        <fieldset className="filter-tabs" aria-label={tr("알림 종류")}>
          {[
            ["all", "전체"],
            ["안 읽음", "안 읽음"],
            ["공지", "공지"],
            ["문의", "문의·답변"],
          ].map(([value, label]) => (
            <Button
              key={value}
              variant="ghost"
              aria-pressed={filter.status === value}
              onClick={() => update({ status: value ?? "all" })}
            >
              {label}
            </Button>
          ))}
        </fieldset>
      )}
      <div
        className={`collection-toolbar${cuePage || projectPage ? " with-date-filter" : ""}`}
      >
        {isManagedCollection(page.id) && (
          <select
            aria-label={tr("보관 상태 필터")}
            value={filter.archive}
            onChange={(event) => {
              update({ archive: event.target.value as ArchiveFilter });
              selectResource();
            }}
          >
            <option value="active">{tr("사용 중")}</option>
            <option value="archived">{tr("보관함")}</option>
            <option value="all">{tr("전체 · 보관 포함")}</option>
          </select>
        )}
        <div className="search-field">
          <Search size={16} />
          <Input
            aria-label={tr("{{value0}} 검색", { value0: page.title })}
            placeholder={
              projectPage
                ? tr("이름, 프로그램, 담당자, 송출매체 검색")
                : tr("이름, 프로그램, 담당자 검색")
            }
            value={filter.query}
            onChange={(e) => update({ query: e.target.value })}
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
          onChange={(e) => update({ program: e.target.value })}
        >
          <option value="all">{tr("모든 프로그램")}</option>
          {[...new Set(items.map((item) => item.program))].map((p) => (
            <option key={p}>{p}</option>
          ))}
        </select>
        <select
          aria-label={tr("상태 필터")}
          value={filter.status}
          onChange={(e) => update({ status: e.target.value })}
        >
          <option value="all">{tr("모든 상태")}</option>
          {[
            ...new Set([
              ...items.map((item) => item.status),
              ...(filter.status === "all" ? [] : [filter.status]),
            ]),
          ].map((s) => (
            <option key={s} value={s}>
              {tr(s)}
            </option>
          ))}
        </select>
        {(cuePage || projectPage) && (
          <BroadcastDateFilter value={filter} onChange={update} />
        )}
        {!listOnly && (
          <div className="view-controls">
            {view === "grid" && (
              <Button
                variant="ghost"
                size="icon"
                aria-label={tr("정렬 순서 변경")}
                title={tr("정렬 순서 변경")}
                aria-pressed={!!filter.sorting[0]?.desc}
                onClick={() =>
                  table.setSorting([
                    { id: "name", desc: !filter.sorting[0]?.desc },
                  ])
                }
              >
                <ArrowUpDown size={16} />
              </Button>
            )}
            {!listOnly && (
              <>
                <span />
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={tr("목록 보기")}
                  title={tr("목록 보기")}
                  aria-pressed={view === "list"}
                  onClick={() => update({ view: "list" })}
                >
                  <List size={17} />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={visual ? tr("썸네일 보기") : tr("카드 보기")}
                  title={visual ? tr("썸네일 보기") : tr("카드 보기")}
                  aria-pressed={view === "grid"}
                  onClick={() => update({ view: "grid" })}
                >
                  <LayoutGrid size={17} />
                </Button>
              </>
            )}
          </div>
        )}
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
          <span>{workspace.name}</span>
        )}
      </div>
      {cuePage &&
        selectedResourceId &&
        !data.cues.some((c) => c.id === selectedResourceId) && (
          <p role="status" className="inline-notice">
            {tr(
              "큐시트를 찾을 수 없습니다. 현재 작업공간에서 다시 선택해 주세요.",
            )}
          </p>
        )}
      {projectPage &&
        selectedResourceId &&
        !data.projects.some((project) => project.id === selectedResourceId) && (
          <p role="status" className="inline-notice">
            {tr(
              "프로젝트를 찾을 수 없습니다. 현재 작업공간에서 다시 선택해 주세요.",
            )}
          </p>
        )}
      <div
        className={`collection-content ${detailed && (persistentDetail || view === "list" || resourceSelected) ? "with-resource-detail" : ""}`}
      >
        <div className="collection-results">
          {shown.length === 0 ? (
            <div className="panel">
              {filter.archive === "archived" &&
              !items.some((item) => item.archivedAt) ? (
                <div className="empty-state">
                  <h3>{tr("보관된 항목이 없습니다")}</h3>
                  <p>
                    {tr(
                      "목록의 더보기 메뉴에서 항목을 보관하면 여기에 표시됩니다.",
                    )}
                  </p>
                  <Button
                    variant="outline"
                    onClick={() => update({ archive: "active" })}
                  >
                    {tr("사용 중 목록 보기")}
                  </Button>
                </div>
              ) : (
                <Empty
                  filtered={activeFilter}
                  reset={activeFilter ? reset : undefined}
                />
              )}
            </div>
          ) : view === "grid" ? (
            <div
              className={`resource-grid ${page.kind === "visual" ? "visual-grid" : ""} ${page.id === "images" ? "image-assets-grid" : ""}`}
            >
              {shown.map((item) => (
                <div className="resource-card-wrapper" key={item.id}>
                  <button
                    type="button"
                    className="resource-card"
                    key={item.id}
                    data-resource-id={detailed ? item.id : undefined}
                    aria-pressed={
                      detailed ? resourceSelected?.id === item.id : undefined
                    }
                    onClick={() => select(item)}
                  >
                    {page.kind === "visual" ? (
                      <GraphicPreview
                        type={page.id}
                        imageSource={item.imageAsset?.source}
                        htmlDocument={
                          page.id === "html"
                            ? data.htmlGraphics.find((g) => g.id === item.id)
                                ?.document
                            : page.id === "bundles"
                              ? bundleHtmlDocument(data, item.id)
                              : undefined
                        }
                        document={
                          page.id === "graphics"
                            ? referenceGraphicPreview(data, item.id)?.document
                            : page.id === "bundles"
                              ? bundlePreviewDocument(data, item.id)
                              : undefined
                        }
                        grid={
                          page.id === "grids"
                            ? data.grids.find((g) => g.id === item.id)?.grid
                            : undefined
                        }
                        title={page.id === "images" ? item.title : item.program}
                        variant={
                          page.id === "graphics"
                            ? (referenceGraphicPreview(data, item.id)
                                ?.variant ?? item.variant)
                            : item.variant
                        }
                      />
                    ) : (
                      <div
                        className={`resource-card-cover tone-${item.variant}`}
                      >
                        <page.icon size={30} strokeWidth={1.3} />
                        <span>
                          {page.id === "programs" ? item.title : item.program}
                        </span>
                      </div>
                    )}
                    <div className="resource-card-body">
                      <div className="resource-card-heading">
                        <strong>{item.title}</strong>
                        <ChevronRight size={16} />
                      </div>
                      {item.imageAsset && (
                        <div className="image-asset-summary">
                          {tr(
                            "{{value0}} × {{value1}}px ·{{value2}}{{value3}} · HD 전체 화면 기준",
                            {
                              value0: item.imageAsset.width,
                              value1: item.imageAsset.height,
                              value2: " ",
                              value3: imageBytes(item.imageAsset.bytes),
                            },
                          )}
                        </div>
                      )}
                      <p>
                        {item.program} <span>·</span> {item.owner}
                      </p>
                      <div className="resource-card-meta">
                        <Status>{item.status}</Status>
                        {item.archivedAt && (
                          <span className="archived-badge">{tr("보관됨")}</span>
                        )}
                        {projectPage && (
                          <span>
                            {
                              data.projects.find(
                                (project) => project.id === item.id,
                              )?.outlet
                            }
                          </span>
                        )}
                        <small>
                          {projectPage
                            ? projectScheduleLabel(
                                data.projects.find(
                                  (project) => project.id === item.id,
                                ) ?? { broadcastDate: "", time: "미정" },
                              )
                            : item.date}
                        </small>
                      </div>
                      {visual && (
                        <ResourceIndicators
                          page={page}
                          item={item}
                          info={resourceInfo.get(item)}
                        />
                      )}
                    </div>
                  </button>
                  <ResourceEditorAction card pageId={page.id} id={item.id} />
                  {canManage && (
                    <div className="card-management">
                      <CollectionActions
                        item={item}
                        onEdit={editItem}
                        onManage={startManage}
                        archiveReason={archiveReason(item)}
                      />
                    </div>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <CollectionTable
              model={model}
              label={page.title}
              selectedId={resourceSelected?.id}
            />
          )}
          <CollectionPagination model={model} label={page.title} />
        </div>
        {cuePage && (view === "list" || resourceSelected) && (
          <Suspense
            fallback={<p role="status">{tr("회차 정보를 여는 중입니다.")}</p>}
          >
            <CueDetail
              cue={data.cues.find((cue) => cue.id === resourceSelected?.id)}
              missing={
                !!selectedResourceId &&
                !data.cues.some((cue) => cue.id === selectedResourceId)
              }
              onClose={() => selectResource()}
              onRestoreFocus={restoreResourceFocus}
            />
          </Suspense>
        )}
        {projectPage && (view === "list" || resourceSelected) && (
          <Suspense
            fallback={
              <p role="status">{tr("프로젝트 정보를 여는 중입니다.")}</p>
            }
          >
            <PlayoutDetail
              project={data.projects.find(
                (project) => project.id === resourceSelected?.id,
              )}
              onClose={() => selectResource()}
              onRestoreFocus={restoreResourceFocus}
            />
          </Suspense>
        )}
        {visual &&
          (persistentDetail || view === "list" || resourceSelected) && (
            <ResourceDetail
              page={page}
              item={resourceSelected}
              info={
                resourceSelected
                  ? resourceInfo.get(resourceSelected)
                  : undefined
              }
              onChange={(patch) => {
                if (resourceSelected)
                  resourceInfo.update(resourceSelected, patch);
              }}
              onClose={() => selectResource()}
              onRestoreFocus={restoreResourceFocus}
            />
          )}
      </div>
      {notice && (
        <p className="inline-notice" role="status">
          <Check size={14} />
          {tr(notice)}
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={tr("안내 닫기")}
            onClick={() => setNotice("")}
          >
            <X size={13} />
          </Button>
        </p>
      )}
      {management && canManage && isManagedCollection(page.id) && (
        <CollectionManageDialog
          key={`${key}:${management.id}:${management.action}`}
          page={page.id}
          id={management.id}
          action={management.action}
          onClose={() => setManagement(null)}
          onRestoreFocus={() => {
            const opener =
              collectionRoot.current?.querySelector<HTMLButtonElement>(
                `button[data-edit-id="${CSS.escape(management.id)}"]`,
              );
            (
              opener ??
              (manageOpener.current?.isConnected
                ? manageOpener.current
                : collectionRoot.current)
            )?.focus({ preventScroll: true });
          }}
          onComplete={(item, action) => {
            if (action === "duplicate") {
              reset();
              revealed.current = null;
              collectionRoot.current
                ?.querySelector<HTMLElement>('[data-slot="table-container"]')
                ?.scrollTo({ left: 0 });
              void navigate({
                to: page.path,
                search: {
                  ...(projectPage ? { project: item.id } : { item: item.id }),
                  newItem: item.id,
                },
                replace: true,
                resetScroll: false,
              });
              setNotice(`‘${item.title}’ 복사본을 목업에 만들었습니다.`);
            } else {
              if (
                selectedResourceId === item.id &&
                !matchesFilters(item, filter)
              )
                selectResource();
              setNotice(
                action === "archive"
                  ? `‘${item.title}’ 항목을 보관함으로 옮겼습니다.`
                  : `‘${item.title}’ 항목을 사용 중 목록으로 복원했습니다.`,
              );
            }
          }}
        />
      )}
      {editingId && canEditBasicInfo(page.id, person) && (
        <BasicInfoDialog
          key={`${key}:${editingId}`}
          page={page.id as EditableCollection}
          id={editingId}
          onClose={() => setEditingId(null)}
          onRestoreFocus={() => {
            const opener =
              collectionRoot.current?.querySelector<HTMLButtonElement>(
                `button[data-edit-id="${CSS.escape(editingId)}"]`,
              );
            (
              opener ??
              (editOpener.current?.isConnected
                ? editOpener.current
                : collectionRoot.current)
            )?.focus({ preventScroll: true });
          }}
          onSaved={(before, after) => {
            if (page.id === "programs" && before.title !== after.title) {
              for (const [filterKey, value] of filters) {
                if (
                  filterKey.includes(`:${workspace.id}:`) &&
                  value.program === before.title
                )
                  filters.set(filterKey, { ...value, program: after.title });
              }
              for (const [itemsKey, value] of additions) {
                if (itemsKey.includes(`:${workspace.id}:`))
                  additions.set(
                    itemsKey,
                    value.map((item) =>
                      item.program === before.title
                        ? { ...item, program: after.title }
                        : item,
                    ),
                  );
              }
              if (filter.program === before.title)
                setFilter((value) => ({ ...value, program: after.title }));
              if (createProgram === before.title) setCreateProgram(after.title);
            }
            if (selectedResourceId === editingId) revealed.current = null;
            setNotice(`‘${after.title}’ 기본 정보를 목업에 반영했습니다.`);
          }}
        />
      )}
      <Dialog
        open={!!selected}
        onOpenChange={(open) => {
          if (!open) {
            setSelected(null);
            selectResource();
          }
        }}
      >
        <DialogContent
          className="detail-dialog"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            (detailOpener.current ?? collectionRoot.current)?.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle>{selected?.title}</DialogTitle>
            <DialogDescription>
              {page.title} · {workspace.name}
            </DialogDescription>
          </DialogHeader>
          {selected && (
            <>
              {page.kind === "visual" && (
                <GraphicPreview
                  type={page.id}
                  document={
                    page.id === "graphics"
                      ? data.graphics.find((g) => g.id === selected.id)
                          ?.document
                      : undefined
                  }
                  variant={selected.variant}
                  title={selected.program}
                />
              )}
              {page.id === "communication" ? (
                <p className="detail-message">{selected.detail}</p>
              ) : (
                <p className="detail-note">{selected.detail}</p>
              )}
              <div className="detail-links">
                {(page.id === "programs"
                  ? ["cuesheets", "graphics", "bundles"]
                  : page.id === "communication"
                    ? ["cuesheets", "graphics"]
                    : ["programs", "communication"]
                )
                  .filter((id) => allowed(pageById(id), person))
                  .map((id) => (
                    <Button key={id} asChild variant="outline">
                      <PageLink id={id}>
                        {pageById(id).title}
                        <ArrowUpRight size={14} />
                      </PageLink>
                    </Button>
                  ))}
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
      <Dialog open={creating} onOpenChange={setCreating}>
        <DialogContent
          className={
            page.id === "programs"
              ? "resource-create-dialog program-form-dialog"
              : undefined
          }
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            createOpener.current?.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle>{page.action}</DialogTitle>
            <DialogDescription>
              {tr("목업 목록에 예시 항목을 추가합니다.")}
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={create}
            className={
              page.id === "programs"
                ? "resource-create-form creative-form program-info-form"
                : "create-form"
            }
          >
            {page.id === "programs" ? (
              <ProgramInfoFields
                titleId="new-title"
                titleLabel={tr("이름")}
                title={title}
                onTitleChange={setTitle}
                invalid={duplicateProgram}
                describedBy={
                  duplicateProgram ? "program-create-error" : undefined
                }
              />
            ) : (
              <>
                <label htmlFor="new-title">{tr("이름")}</label>
                <Input
                  id="new-title"
                  value={title}
                  maxLength={160}
                  required
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={
                    page.id === "cuesheets"
                      ? tr("예: 09.27 일요일 본방송")
                      : tr("프로그램 이름")
                  }
                />
              </>
            )}
            {duplicateProgram && (
              <p
                id="program-create-error"
                role="alert"
                className="basic-info-error"
              >
                {tr("이미 사용 중인 프로그램 이름입니다.")}
              </p>
            )}
            {page.id === "cuesheets" && (
              <>
                <label htmlFor="new-program">{tr("프로그램")}</label>
                <select
                  id="new-program"
                  value={createProgram}
                  onChange={(e) => setCreateProgram(e.target.value)}
                >
                  {(data.programs.length
                    ? data.programs.map((p) => p.title)
                    : ["미지정"]
                  ).map((p) => (
                    <option key={p}>{p}</option>
                  ))}
                </select>
              </>
            )}
            {cuePage && (
              <>
                <label htmlFor="new-cue-date">{tr("방송 일자")}</label>
                <Input
                  id="new-cue-date"
                  type="date"
                  min="0001-01-01"
                  max="9999-12-31"
                  value={createDate}
                  onChange={(event) => {
                    setCreateDate(event.target.value);
                    if (!event.target.value) setCreateTime("");
                  }}
                />
                <label htmlFor="new-cue-time">{tr("방송 시간")}</label>
                <Input
                  id="new-cue-time"
                  type="time"
                  value={createTime}
                  disabled={!createDate}
                  onChange={(event) => setCreateTime(event.target.value)}
                />
                <p>
                  {tr(
                    "방송 일자만 지정할 수 있습니다. 비워 두면 일자 미정으로 추가합니다.",
                  )}
                </p>
              </>
            )}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setCreating(false)}
              >
                {tr("취소")}
              </Button>
              <Button
                type="submit"
                disabled={
                  !title.trim() ||
                  duplicateProgram ||
                  (cuePage && invalidCreateDate)
                }
              >
                {tr("목록에 추가")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

const referenceNavigationHref = (path: string) => ({ to: path });
function PageMap() {
  useLocale();
  const { person, menu, setMenu } = useMock();
  const available = pages.filter((page) => allowed(page, person));
  return (
    <NavigationPageMap
      name={person.name}
      roleLabel={person.roles.map((role) => tr(roleNames[role])).join(" · ")}
      available={available}
      defaultIds={available
        .filter((page) => defaultMenu(page, person))
        .map((page) => page.id)}
      menu={menu}
      setMenu={setMenu}
      href={referenceNavigationHref}
    />
  );
}
function Preferences() {
  useLocale();
  const { person, theme, setTheme, color, menu, setMenu, reset } = useMock();
  const available = pages.filter((page) => allowed(page, person));
  return (
    <NavigationPreferences
      name={person.name}
      roleLabel={person.roles.map((role) => tr(roleNames[role])).join(" · ")}
      available={available}
      defaultIds={available
        .filter((page) => defaultMenu(page, person))
        .map((page) => page.id)}
      menu={menu}
      setMenu={setMenu}
      href={referenceNavigationHref}
      theme={theme}
      setTheme={setTheme}
      identity={color}
      reset={reset}
    />
  );
}
function Workspaces() {
  useLocale();
  const { workspace, selectWorkspace } = useMock();
  return (
    <div className="page">
      <div className="page-heading">
        <div>
          <div className="eyebrow">{tr("워크스페이스")}</div>
          <h1>{tr("작업공간")}</h1>
          <p>{tr("함께 작업할 공간을 선택하세요.")}</p>
        </div>
      </div>
      <div className="workspace-grid">
        {workspaces.map((w) => (
          <div className="panel workspace-card" key={w.id}>
            <span className="workspace-mark">W</span>
            <h2>{w.name}</h2>
            <p>
              {w.programs.length
                ? tr("{{value0}}개 프로그램 · 예시 작업공간", {
                    value0: w.programs.length,
                  })
                : tr("빈 목록을 확인할 수 있는 예시 공간")}
            </p>
            <Button
              asChild
              variant={workspace.id === w.id ? "outline" : "default"}
            >
              <Link to="/dashboard/" onClick={() => selectWorkspace(w.id)}>
                {workspace.id === w.id ? tr("현재 작업공간") : tr("선택")}
                <ChevronRight size={15} />
              </Link>
            </Button>
          </div>
        ))}
      </div>
    </div>
  );
}
export function Missing({ denied = false }: { denied?: boolean }) {
  useLocale();
  return (
    <div className="missing-page">
      <LockKeyhole size={34} strokeWidth={1.2} />
      <h1>
        {denied
          ? tr("접근할 수 없는 페이지입니다")
          : tr("페이지를 찾을 수 없습니다")}
      </h1>
      <p>
        {denied
          ? tr("현재 예시 사용자에게 허용되지 않은 메뉴입니다.")
          : tr("주소를 확인하거나 전체 메뉴에서 다시 찾아보세요.")}
      </p>
      <div>
        <Button asChild>
          <PageLink id="dashboard">
            <ArrowLeft size={15} />
            {tr("대시보드")}
          </PageLink>
        </Button>
        <Button asChild variant="outline">
          <PageLink id="all-pages">{tr("전체 메뉴")}</PageLink>
        </Button>
      </div>
    </div>
  );
}
