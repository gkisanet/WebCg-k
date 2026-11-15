import { Link, useLocation } from "@tanstack/react-router";
import {
  type CommunicationNewsItem,
  communicationNewsSummarySchema,
  type DesignTaskSummary,
  designTaskPageSchema,
  type PlayoutSummary,
} from "@webcg/contracts";
import {
  ArrowUpRight,
  CalendarDays,
  ChevronRight,
  Folder,
  Inbox,
  ListVideo,
  Monitor,
  RefreshCw,
} from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  HomeWorkContent,
  HomeWorkFilters,
  useHomeWorkFilter,
} from "../../components/HomeWork";
import { Status } from "../../components/Status";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { formatLocale, tr, useLocale } from "../../i18n";
import {
  type CuesheetSummary,
  type GraphicApi,
  messageFor,
  RequestError,
} from "../../services/api";
import { designTaskLabel } from "../communication/DesignTaskDetail";
import { useWorkspaceApi } from "../context";
import { useCuesheetPreparation } from "../cuesheet/useCuesheetPreparation";
import { availablePages, productHome, productRole } from "../shell/navigation";
import { HomeBroadcast } from "./HomeBroadcast";
import {
  assignedHomeRows,
  calendarDate,
  type HomeRow,
  scheduledHomeRows,
} from "./home-data";

type Rows<T> = {
  phase: "loading" | "ready" | "denied" | "error";
  items: T[];
  error: string;
};

/** Separate receipts keep a failed service from masquerading as an empty home. */
function useRows<T>(
  api: GraphicApi,
  path: string,
  enabled: boolean,
  cursorName: "after" | "before" = "after",
  parse?: (
    raw: unknown,
    api: GraphicApi,
  ) => { items: T[]; nextCursor: string | null },
  refresh = false,
) {
  const [state, setState] = useState<
      Rows<T> & {
        api: GraphicApi;
        path: string;
        cursorName: "after" | "before";
      }
    >({
      phase: "loading",
      items: [],
      error: "",
      api,
      path,
      cursorName,
    }),
    [attempt, retry] = useState(0);
  useEffect(() => {
    if (!refresh || !enabled) return;
    const update = () => {
      if (document.visibilityState === "visible") retry((n) => n + 1);
    };
    const timer = setInterval(update, 30000);
    window.addEventListener("focus", update);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", update);
    };
  }, [refresh, enabled]);
  useEffect(() => {
    void attempt;
    if (!enabled) {
      setState({
        phase: "denied",
        items: [],
        error: "",
        api,
        path,
        cursorName,
      });
      return;
    }
    const abort = new AbortController();
    setState({
      phase: "loading",
      items: [],
      error: "",
      api,
      path,
      cursorName,
    });
    void (async () => {
      const items: T[] = [],
        seen = new Set<string>();
      let cursor: string | null = null;
      do {
        const value: { items: T[]; nextCursor: string | null } =
          await api.request<{ items: T[]; nextCursor: string | null }>(
            `${path}${cursor ? `${path.includes("?") ? "&" : "?"}${cursorName}=${encodeURIComponent(cursor)}` : ""}`,
            { signal: abort.signal },
          );
        const page = parse ? parse(value, api) : value;
        items.push(...page.items);
        cursor = page.nextCursor;
        if (cursor && seen.has(cursor))
          throw Error("home_page_cursor_repeated");
        if (cursor) seen.add(cursor);
      } while (cursor);
      if (!abort.signal.aborted)
        setState({
          phase: "ready",
          items,
          error: "",
          api,
          path,
          cursorName,
        });
    })().catch((error: unknown) => {
      if (abort.signal.aborted) return;
      const denied = error instanceof RequestError && error.status === 403;
      setState({
        phase: denied ? "denied" : "error",
        items: [],
        error: messageFor(error),
        api,
        path,
        cursorName,
      });
      if (denied) void api.session.refreshAccess().catch(() => {});
    });
    return () => abort.abort();
  }, [api, path, enabled, cursorName, attempt, parse]);
  const current =
      state.api === api &&
      state.path === path &&
      state.cursorName === cursorName,
    visible: Rows<T> = !enabled
      ? { phase: "denied", items: [], error: "" }
      : current
        ? state
        : { phase: "loading", items: [], error: "" };
  return { ...visible, retry: () => retry((value) => value + 1) };
}

function parseTeamNotices(raw: unknown, api: GraphicApi) {
  const value = communicationNewsSummarySchema.parse(raw);
  if (value.workspaceId !== api.workspace || value.actorId !== api.owner)
    throw Error("팀 공지의 작업공간과 계정을 확인하지 못했습니다.");
  return value;
}
function parseHomeTasks(raw: unknown, api: GraphicApi) {
  const value = designTaskPageSchema.parse(raw);
  if (value.workspaceId !== api.workspace || value.actorId !== api.owner)
    throw Error("디자인 작업의 작업공간과 계정을 확인하지 못했습니다.");
  return value;
}

function ResourceState({
  label,
  state,
}: {
  label: string;
  state: Rows<unknown> & { retry: () => void };
}) {
  useLocale();
  if (state.phase === "ready") return null;
  if (state.phase === "loading")
    return (
      <div
        role="status"
        aria-label={tr("{{value0}} 불러오는 중", { value0: label })}
        className="home-work-list"
      >
        <span className="sr-only">
          {tr("{{value0}} 자료를 불러오고 있습니다.", { value0: label })}
        </span>
        {[0, 1].map((id) => (
          <div key={id} className="home-work-item" aria-hidden="true">
            <span className="home-work-icon animate-pulse" />
            <div className="home-work-copy animate-pulse">
              <div className="h-4 w-2/3 rounded bg-muted" />
              <div className="mt-2 h-3 w-1/3 rounded bg-muted" />
            </div>
          </div>
        ))}
      </div>
    );
  return (
    <div className="home-side-empty">
      <p role="alert">
        {state.phase === "denied"
          ? tr("{{value0}} 조회 권한을 확인해 주세요.", { value0: label })
          : tr("{{value0}} 자료를 불러오지 못했습니다. {{value1}}", {
              value0: label,
              value1: state.error,
            })}
      </p>
      <Button variant="ghost" size="sm" onClick={state.retry}>
        <RefreshCw size={14} />
        {tr("다시 확인")}
      </Button>
    </div>
  );
}

function SectionHeading({
  title,
  all,
  workspace,
  tab,
}: {
  title: string;
  all?: string;
  workspace: string;
  tab?: "tasks" | "news";
}) {
  useLocale();
  return (
    <div className="section-heading">
      <h2>{title}</h2>
      {all && (
        <Link
          to={all}
          search={{ workspace, ...(tab ? { tab } : {}) }}
          className="quiet-link"
        >
          {tr("전체 보기 ")}
          <ArrowUpRight size={14} />
        </Link>
      )}
    </div>
  );
}
function WorkLink({
  row,
  workspace,
  compact = false,
  status,
}: {
  row: HomeRow;
  workspace: string;
  compact?: boolean;
  status?: string;
}) {
  useLocale();
  const Icon = row.page === "cuesheets" ? Folder : ListVideo;
  return (
    <Link
      to={`/${row.page}/${encodeURIComponent(row.id)}/`}
      search={{ workspace, fromDashboard: row.key }}
      className={`home-work-item ${compact ? "compact" : "home-work-row"}`}
      data-home-key={row.key}
      data-home-cue={row.cueId}
    >
      {compact ? (
        <>
          <span className="home-work-icon">
            <Icon size={18} />
          </span>
          <div className="home-work-copy">
            <div className="home-work-context">
              <span>{row.kind}</span>
            </div>
            <strong>{row.title}</strong>
            <small>{row.when}</small>
          </div>
          <Status>{status ?? row.status}</Status>
          <ChevronRight size={16} className="home-work-arrow" />
        </>
      ) : (
        <HomeWorkContent
          icon={Icon}
          kind={row.kind}
          title={row.title}
          program={row.program}
          when={row.when}
          status={<Status>{status ?? row.status}</Status>}
        />
      )}
    </Link>
  );
}

export function Dashboard() {
  useLocale();
  const root = useRef<HTMLDivElement>(null),
    search = useLocation({ select: (location) => location.searchStr }),
    returning = new URLSearchParams(search).get("item");
  const api = useWorkspaceApi(),
    state = useSyncExternalStore(api.session.subscribe, api.session.snapshot),
    membership = state.access?.workspaces.find(
      (item) => item.id === api.workspace,
    ),
    role = productRole(membership?.jobRole),
    home = productHome(membership?.jobRole),
    pages = availablePages(membership),
    canRead = api.allowed(),
    canCues = canRead && pages.some((page) => page.id === "cuesheets"),
    canProjects = canRead && pages.some((page) => page.id === "playout"),
    canCommunication =
      canRead && pages.some((page) => page.id === "communication");
  const [filter, setFilter] = useHomeWorkFilter(
    JSON.stringify(["product", api.workspace, api.owner]),
  );
  const cueWork =
      canCues &&
      (role === "editorial" ||
        role === "production" ||
        role === "design" ||
        role === null),
    projectWork =
      canProjects &&
      (role === "production" || role === "playout" || role === null);
  const assignedCues = useRows<CuesheetSummary>(
      api,
      `/cuesheets?limit=100&assigneeActorId=${encodeURIComponent(api.owner)}`,
      cueWork,
    ),
    assignedProjects = useRows<PlayoutSummary>(
      api,
      `/playout-projects?limit=100&assigneeActorId=${encodeURIComponent(api.owner)}`,
      projectWork,
    ),
    cues = useRows<CuesheetSummary>(api, "/cuesheets?limit=100", canCues),
    projects = useRows<PlayoutSummary>(
      api,
      "/playout-projects?limit=100",
      canProjects,
    ),
    requests = useRows<DesignTaskSummary>(
      api,
      "/communication/tasks?subset=mine",
      canCommunication,
      "before",
      parseHomeTasks,
      true,
    ),
    notices = useRows<CommunicationNewsItem>(
      api,
      "/communication/news/summary",
      canCommunication,
      "before",
      parseTeamNotices,
    ),
    programs = useRows<{ id: string; title: string }>(
      api,
      "/programs?limit=100",
      canRead && pages.some((page) => page.id === "programs"),
    );
  const allTasks = requests.items,
    work = assignedHomeRows(
      assignedCues.items,
      assignedProjects.items,
      api.owner,
    ),
    workItems = work.filter(
      (row) => !allTasks.some((task) => task.cuesheetId === row.cueId),
    ),
    kinds = [
      ...allTasks.map(() => "디자인 요청"),
      ...workItems.map((row) => row.kind),
    ],
    activeFilter = kinds.includes(filter) ? filter : "all",
    tasks = allTasks
      .filter(() => activeFilter === "all" || activeFilter === "디자인 요청")
      .slice(0, 6),
    visibleWork = workItems
      .filter((row) => activeFilter === "all" || activeFilter === row.kind)
      .slice(0, 6 - tasks.length),
    filteredCount =
      activeFilter === "all"
        ? kinds.length
        : kinds.filter((kind) => kind === activeFilter).length,
    schedule = scheduledHomeRows(
      cues.items,
      projects.items,
      visibleWork,
      calendarDate(),
    ).filter((row) => !tasks.some((task) => task.cuesheetId === row.cueId));
  const programName = (id: string | null | undefined) =>
    programs.items.find((program) => program.id === id)?.title;
  const preparation = useCuesheetPreparation(
    api,
    [...visibleWork, ...schedule]
      .filter((row) => row.page === "cuesheets")
      .map((row) => row.id),
  );
  const workStates = [
    ...(cueWork
      ? [
          {
            get label() {
              return tr("내 큐시트");
            },
            state: assignedCues,
          },
        ]
      : []),
    ...(projectWork
      ? [
          {
            get label() {
              return tr("내 프로젝트");
            },
            state: assignedProjects,
          },
        ]
      : []),
    ...(canCommunication
      ? [
          {
            get label() {
              return tr("디자인 작업");
            },
            state: requests,
          },
        ]
      : []),
  ];
  const workReady =
      workStates.length > 0 &&
      workStates.every((item) => item.state.phase === "ready"),
    scheduleReady =
      (canCues || canProjects) &&
      (!canCues || cues.phase === "ready") &&
      (!canProjects || projects.phase === "ready"),
    workTitle = role === "technical" ? "점검할 장비" : "내 작업";
  const focusReady = workStates.every((item) => item.state.phase !== "loading");
  useEffect(() => {
    if (
      !returning ||
      !focusReady ||
      (canProjects && returning.startsWith("playout:"))
    )
      return;
    const link = root.current?.querySelector<HTMLElement>(
      `[data-home-key="${CSS.escape(returning)}"]`,
    );
    (link ?? root.current?.querySelector<HTMLElement>("h1"))?.focus();
  }, [returning, focusReady, canProjects]);
  const footerIds = [
      ...new Set([...workItems.map((row) => row.page), home.primary]),
    ],
    footerPages = footerIds.flatMap((id) => {
      const page = pages.find((item) => item.id === id);
      return page ? [page] : [];
    });
  return (
    <div className="page dashboard" ref={root}>
      <div className="page-heading">
        <div>
          <h1 tabIndex={-1}>{home.title}</h1>
          <p>
            {tr("{{value0}}님, {{value1}}", {
              value0: state.accountLabel ?? api.owner,
              value1: home.sub,
            })}
          </p>
        </div>
        <span className="home-example-date">
          <CalendarDays size={15} />
          {new Intl.DateTimeFormat(formatLocale(), {
            dateStyle: "medium",
          }).format(new Date())}
        </span>
      </div>
      {canProjects && <HomeBroadcast returning={returning} />}
      <div className="dashboard-grid">
        <section className="panel home-work-panel" aria-label={workTitle}>
          <SectionHeading title={workTitle} workspace={api.workspace} />
          <HomeWorkFilters
            kinds={kinds}
            value={activeFilter}
            onChange={setFilter}
          />
          {role === "design" && (
            <p className="home-section-note">
              {tr("내 담당 항목과 팀에 들어온 디자인 요청")}
            </p>
          )}
          {workStates.map((item) => (
            <ResourceState key={item.label} {...item} />
          ))}
          {(tasks.length > 0 || visibleWork.length > 0) && (
            <div className="home-work-list">
              {tasks.map((task) => (
                <Link
                  key={task.id}
                  to="/communication/"
                  search={{
                    workspace: api.workspace,
                    tab: "tasks",
                    item: task.id,
                    fromDashboard: `request:${task.id}`,
                  }}
                  className="home-work-item home-work-row"
                  data-home-key={`request:${task.id}`}
                >
                  <HomeWorkContent
                    icon={Inbox}
                    kind={tr("디자인 요청")}
                    title={task.title}
                    program={
                      programName(
                        cues.items.find((cue) => cue.id === task.cuesheetId)
                          ?.programId,
                      ) ?? task.cuesheetTitle
                    }
                    requester={task.author.label}
                    when={
                      task.due
                        ? `마감 ${new Intl.DateTimeFormat(formatLocale(), { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(task.due))}`
                        : "일정 미정"
                    }
                    status={
                      <Badge
                        variant="outline"
                        className={`status ${task.needsReview || task.status === "review" ? "warning" : "neutral"}`}
                      >
                        <span className="status-dot" />
                        {task.needsReview
                          ? tr("재확인 필요")
                          : designTaskLabel[task.status]}
                      </Badge>
                    }
                  />
                </Link>
              ))}
              {visibleWork.map((row) => (
                <WorkLink
                  key={row.key}
                  row={{ ...row, program: programName(row.programId) }}
                  workspace={api.workspace}
                  status={
                    row.page === "cuesheets"
                      ? (preparation.get(row.id)?.status ?? "확인 중")
                      : undefined
                  }
                />
              ))}
            </div>
          )}
          {workReady && !tasks.length && !workItems.length && (
            <div className="home-empty">
              <Inbox size={25} />
              <strong>{tr("현재 맡은 작업이 없습니다")}</strong>
              <p>{tr("담당 항목과 진행 상황이 여기에 표시됩니다.")}</p>
            </div>
          )}
          {role === "technical" && (
            <div className="home-empty">
              <Monitor size={25} />
              <strong>{tr("장비 점검 연결 준비")}</strong>
              <p>
                {tr(
                  "장비 현황과 점검 항목을 이 위치에서 확인할 수 있도록 연결하고 있습니다.",
                )}
              </p>
            </div>
          )}
          {role === "design" && (
            <p className="home-side-empty">
              {tr("그래픽 원본 목록 연결을 준비하고 있습니다.")}
            </p>
          )}
          {!workStates.length && role !== "technical" && (
            <p className="home-side-empty">
              {tr("내 작업 자료를 조회할 권한을 확인해 주세요.")}
            </p>
          )}
          <div className="home-work-footer">
            <span>
              {workReady && filteredCount > 6
                ? tr("{{value0}}개 표시 · 전체 {{value1}}개", {
                    value0: tasks.length + visibleWork.length,
                    value1: filteredCount,
                  })
                : ""}
            </span>
            <div>
              {role === "design" && canCommunication && (
                <Link
                  to="/communication/"
                  search={{ workspace: api.workspace, tab: "tasks" }}
                  className="quiet-link"
                >
                  {tr("내 할 일 모두 보기")}
                </Link>
              )}
              {footerPages.map((page) => (
                <Link
                  key={page.id}
                  to={page.path}
                  search={{ workspace: api.workspace }}
                  className="quiet-link"
                >
                  {page.title}
                  {page.id === "all-pages" ? "" : tr(" 목록")}{" "}
                  <ArrowUpRight size={13} />
                </Link>
              ))}
            </div>
          </div>
        </section>
        <aside className="dashboard-aside">
          <section
            className="panel home-schedule-panel"
            aria-label={tr("방송 예정")}
          >
            <SectionHeading title={tr("방송 예정")} workspace={api.workspace} />
            {canCues && (
              <ResourceState label={tr("큐시트 일정")} state={cues} />
            )}
            {canProjects && (
              <ResourceState label={tr("프로젝트 일정")} state={projects} />
            )}
            {schedule.length > 0 && (
              <div className="home-schedule-list">
                {schedule.map((row) => (
                  <WorkLink
                    key={row.key}
                    row={row}
                    workspace={api.workspace}
                    compact
                    status={
                      row.page === "cuesheets"
                        ? (preparation.get(row.id)?.status ?? "확인 중")
                        : undefined
                    }
                  />
                ))}
              </div>
            )}
            {scheduleReady && !schedule.length && (
              <p className="home-side-empty">
                {tr("추가로 표시할 방송 일정이 없습니다.")}
              </p>
            )}
            {!canCues && !canProjects && (
              <p className="home-side-empty">
                {tr("방송 일정을 조회할 권한을 확인해 주세요.")}
              </p>
            )}
          </section>
          <section className="panel notice-panel" aria-label={tr("팀 알림")}>
            <SectionHeading
              title={tr("팀 알림")}
              all={canCommunication ? "/communication/" : undefined}
              workspace={api.workspace}
              tab="news"
            />
            <ResourceState label={tr("팀 공지")} state={notices} />
            {notices.items.slice(0, 3).map((notice) => (
              <Link
                key={notice.id}
                to="/communication/"
                search={{
                  workspace: api.workspace,
                  tab: "news",
                  item: notice.id,
                  fromDashboard: `communication:${notice.id}`,
                }}
                className="notice-item"
                data-home-key={`communication:${notice.id}`}
              >
                <div>
                  <strong>
                    {notice.type === "notice"
                      ? notice.notice.title
                      : notice.type === "thread"
                        ? notice.thread.title
                        : notice.type === "task"
                          ? notice.task.title
                          : notice.projectTitle}
                  </strong>
                  <small>
                    {notice.type === "notice"
                      ? `${notice.notice.pinned ? "고정 공지" : "공지"} · ${notice.notice.programTitle ?? "작업공간 전체"}`
                      : notice.type === "thread"
                        ? tr("공지 · {{value0}}", {
                            value0: notice.thread.targetTitle,
                          })
                        : tr("팀 안내")}
                  </small>
                </div>
                {!notice.read && (
                  <span
                    className="unread-dot"
                    role="img"
                    aria-label={tr("안 읽음")}
                  />
                )}
              </Link>
            ))}
            {notices.phase === "ready" && !notices.items.length && (
              <p className="home-side-empty">
                {tr("새로운 팀 알림이 없습니다.")}
              </p>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}
