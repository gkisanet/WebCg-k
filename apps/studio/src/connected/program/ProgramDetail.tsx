import {
  Link,
  useBlocker,
  useLocation,
  useParams,
} from "@tanstack/react-router";
import {
  type PlayoutSummary,
  type ProgramDesignCatalog,
  type ProgramRecord,
  playoutSummarySchema,
  programRecordSchema,
  type WorkspaceMember,
} from "@webcg/contracts";
import {
  ArrowLeft,
  ArrowUpRight,
  CalendarDays,
  ChevronRight,
  LayoutDashboard,
  ListChecks,
  Palette,
  Pencil,
  Radio,
  RefreshCw,
} from "lucide-react";
import { useCallback, useRef, useState, useSyncExternalStore } from "react";
import { DetailHint } from "../../components/DetailPanel";
import { Status } from "../../components/Status";
import { Button } from "../../components/ui/button";
import { MonitorViewport } from "../../features/playout/MonitorViewport";
import { ProgramMonitor } from "../../features/playout/ProgramMonitor";
import type { TimedPgmSummary } from "../../features/playout/pgm-watch-model";
import { usePgmWatch } from "../../features/playout/usePgmWatch";
import { ProgramDetailHeading } from "../../features/program/ProgramDetailHeading";
import { tr, useLocale } from "../../i18n";
import type { CuesheetSummary, GraphicApi } from "../../services/api";
import { graphicWriteFor } from "../../services/graphic-writes";
import { useWorkspaceApi } from "../context";
import { DashboardReturn } from "../dashboard/DashboardReturn";
import { calendarDate } from "../dashboard/home-data";
import { useHomePgmFrame } from "../dashboard/useHomePgmFrame";
import { libraryPages } from "../library/library-api";
import { connectedSearchParams } from "../shell/route-search";
import { nextBroadcastProject } from "./next-broadcast";
import { ProgramCueTheme } from "./ProgramCueTheme";
import { ProgramForm, programDirectory } from "./Programs";
import { ConnectedProgramThemes } from "./ProgramThemes";
import {
  type ProgramResult,
  programResult,
  readDesignCatalog,
  useProgramRead,
} from "./program-api";
import "../../features/program/programs.css";
import "../dashboard/home-broadcast.css";

type Data = {
  program: ProgramRecord;
  catalog: ProgramDesignCatalog;
  cues: CuesheetSummary[];
  projects: PlayoutSummary[];
  members: WorkspaceMember[];
  programs: ProgramRecord[];
};
const tabs = [
  { id: "overview", name: "개요", icon: LayoutDashboard },
  { id: "cuesheets", name: "큐시트", icon: ListChecks },
  { id: "design", name: "디자인 테마", icon: Palette },
  { id: "playout", name: "송출", icon: Radio },
];
export function ConnectedProgramDetail() {
  useLocale();
  const api = useWorkspaceApi();
  const [editing, setEditing] = useState(false);
  const editOpener = useRef<HTMLButtonElement | null>(null);
  const auth = useSyncExternalStore(
    api.session.subscribe,
    api.session.snapshot,
  );
  const { programId = "" } = useParams({ strict: false });
  const search = connectedSearchParams(
    useLocation({ select: (l) => l.searchStr }),
  );
  const job = auth.access?.workspaces.find(
    (w) => w.id === api.workspace,
  )?.jobRole;
  const preferred =
    job === "designer"
      ? "design"
      : job === "reporter"
        ? "cuesheets"
        : job === "operator"
          ? "playout"
          : "overview";
  const tab =
    tabs.find((t) => t.id === (search.get("tab") ?? preferred))?.id ??
    "overview";
  const read = useCallback(
    async (signal: AbortSignal): Promise<Data> => {
      const [raw, catalog, cues, projects, directory] = await Promise.all([
        api.request<{ program: unknown }>(
          `/programs/${encodeURIComponent(programId)}`,
          { signal },
        ),
        api.request(`/programs/${encodeURIComponent(programId)}/designs`, {
          signal,
        }),
        libraryPages<CuesheetSummary>(
          api,
          `/cuesheets?programId=${encodeURIComponent(programId)}`,
          signal,
          100,
        ),
        libraryPages<unknown>(
          api,
          `/playout-projects?programId=${encodeURIComponent(programId)}`,
          signal,
          100,
        ),
        programDirectory(api, signal),
      ]);
      const program = programRecordSchema.parse(raw.program);
      if (
        program.id !== programId ||
        program.workspaceId !== api.workspace ||
        cues.some((c) => c.programId !== programId)
      )
        throw Error("invalid_response");
      return {
        program,
        catalog: readDesignCatalog(catalog, programId),
        cues,
        projects: projects
          .map((p) => playoutSummarySchema.parse(p))
          .filter((p) => p.programId === programId),
        members: directory.members,
        programs: directory.programs,
      };
    },
    [api, programId],
  );
  const head = useProgramRead(api, `program:${programId}`, read);
  const [receipt, setReceipt] = useState<{ base: Data; value: Data } | null>(
    null,
  );
  const data = receipt?.base === head.value ? receipt.value : head.value;
  const writer = graphicWriteFor<ProgramResult>(
    api,
    `program:${programId}`,
    (value, command) => programResult(api, value, command),
  );
  const command = useSyncExternalStore(writer.subscribe, writer.snapshot);
  useBlocker({
    shouldBlockFn: () => !!writer.snapshot().pending,
    enableBeforeUnload: !!command.pending,
  });
  const accept = (result: ProgramResult) => {
    if (!data || !head.value) return;
    const program = result.program ?? {
      ...data.program,
      ...(result.programRevision ? { revision: result.programRevision } : {}),
    };
    const catalog = {
      ...data.catalog,
      programRevision: program.revision,
      versions: result.design
        ? [
            ...data.catalog.versions.filter((d) => d.id !== result.design?.id),
            result.design,
          ]
        : data.catalog.versions,
      ...(result.defaultDesign !== undefined
        ? { defaultDesign: result.defaultDesign }
        : {}),
    };
    setReceipt({ base: head.value, value: { ...data, program, catalog } });
  };
  if (!data)
    return (
      <section className="page">
        <p role={head.error ? "alert" : "status"}>
          {head.error || tr("프로그램을 불러오는 중…")}
        </p>
        {head.error && (
          <Button onClick={head.refresh} variant="outline">
            {tr("다시 불러오기")}
          </Button>
        )}
      </section>
    );
  const { program, catalog, cues, projects, members } = data;
  const nextBroadcast = nextBroadcastProject(projects, calendarDate());
  const defaultTheme = catalog.versions.find(
    (t) => t.id === catalog.defaultDesign?.id,
  );
  const themeLabel = catalog.defaultDesign
    ? `${defaultTheme?.title ?? catalog.defaultDesign.id} · v${catalog.defaultDesign.revision}`
    : "미지정";
  const link = (id: string, label: string) => (
    <Button variant="outline" asChild>
      <Link
        to={`/${id}/`}
        search={{ workspace: api.workspace, program: program.id }}
      >
        {label}
        <ArrowUpRight size={14} />
      </Link>
    </Button>
  );
  const detailsSearch = {
    ...Object.fromEntries(search),
    workspace: api.workspace,
  };
  return (
    <div className="page program-detail">
      <div className="program-return-links">
        <DashboardReturn />
        {search.get("fromProject") && (
          <Link
            className="quiet-link"
            to={`/playout/${encodeURIComponent(search.get("fromProject") ?? "")}/`}
            search={{ workspace: api.workspace }}
          >
            <ArrowLeft size={14} />
            {tr("송출 프로젝트로 돌아가기")}
          </Link>
        )}
        <Link
          className="quiet-link"
          to="/programs/"
          search={{ workspace: api.workspace }}
        >
          <ArrowLeft size={14} />
          {tr("프로그램 목록")}
        </Link>
      </div>
      <ProgramDetailHeading
        title={program.title}
        workspace={
          auth.access?.workspaces.find((w) => w.id === api.workspace)?.name ??
          api.workspace
        }
        assignee={
          members.find((m) => m.actorId === program.assigneeActorId)?.label ??
          program.assigneeActorId ??
          "미지정"
        }
        actions={
          <>
            {api.allowed("draft.edit") && (
              <Button
                ref={editOpener}
                variant="outline"
                disabled={head.loading || !!head.error || !!command.pending}
                onClick={() => setEditing(true)}
              >
                <Pencil size={14} aria-hidden="true" />
                {tr("기본 정보 수정")}
              </Button>
            )}
            <Button
              variant="outline"
              disabled={head.loading || !!command.pending}
              onClick={head.refresh}
            >
              <RefreshCw size={14} aria-hidden="true" />
              {tr("최신본 확인")}
            </Button>
          </>
        }
      />
      {head.error && <p role="alert">{head.error}</p>}
      <nav className="program-tabs" aria-label={tr("프로그램 상세 메뉴")}>
        {tabs.map((t) => (
          <Link
            key={t.id}
            to={`/programs/${encodeURIComponent(program.id)}/`}
            search={{ ...detailsSearch, tab: t.id }}
            aria-current={tab === t.id ? "page" : undefined}
          >
            <t.icon size={16} aria-hidden="true" />
            {tr(t.name)}
            {t.id === "cuesheets" && <span>{cues.length}</span>}
            {t.id === "design" && <span>{catalog.versions.length}</span>}
            {t.id === "playout" && <span>{projects.length}</span>}
          </Link>
        ))}
      </nav>
      {tab === "overview" && (
        <div className="program-overview">
          <section className="panel program-summary">
            <div className="section-heading">
              <h2>{tr("프로그램 현황")}</h2>
              <Status>
                {cues.length ? tr("제작 진행 중") : tr("큐시트 준비")}
              </Status>
            </div>
            <dl>
              <div>
                <dt>
                  <CalendarDays size={15} aria-hidden="true" />
                  {tr("다음 방송")}
                </dt>
                <dd title={tr("오늘을 포함한 가장 가까운 방송일")}>
                  {nextBroadcast ? (
                    <Link
                      to="/playout/$projectId"
                      params={{ projectId: nextBroadcast.id }}
                      search={{ workspace: api.workspace }}
                      aria-label={tr(
                        "다음 방송 {{value0}} {{value1}} {{value2}} 열기",
                        {
                          value0: nextBroadcast.airDate,
                          value1: nextBroadcast.outlet,
                          value2: nextBroadcast.title,
                        },
                      )}
                    >
                      {nextBroadcast.airDate} · {nextBroadcast.outlet}
                    </Link>
                  ) : projects.some((project) => project.airDate) ? (
                    tr("예정된 방송 없음")
                  ) : (
                    tr("일정 미등록")
                  )}
                </dd>
              </div>
              <div>
                <dt>
                  <Palette size={15} aria-hidden="true" />
                  {tr("그래픽 원본 기본 테마")}
                </dt>
                <dd>{themeLabel}</dd>
              </div>
            </dl>
          </section>
          <section className="panel program-summary">
            <h2>
              {tr("제작 준비")}{" "}
              <DetailHint label={tr("제작 순서 안내")}>
                {tr(
                  "내용을 준비한 뒤 테마를 선택하고, 완성된 큐시트를 송출 프로젝트로 연결합니다.",
                )}
              </DetailHint>
            </h2>
            <div className="program-progress">
              {tabs
                .filter((t) => t.id !== "overview")
                .map((t) => (
                  <Link
                    key={t.id}
                    to={`/programs/${encodeURIComponent(program.id)}/`}
                    search={{ ...detailsSearch, tab: t.id }}
                  >
                    <span>
                      <t.icon size={16} aria-hidden="true" />
                      {tr(t.name)}
                    </span>
                    <strong>
                      {t.id === "cuesheets"
                        ? tr("{{value0}}건", { value0: cues.length })
                        : t.id === "design"
                          ? tr("{{value0}}개 게시", {
                              value0: catalog.versions.filter(
                                (v) => v.publishedRevision,
                              ).length,
                            })
                          : tr("{{value0}}개", { value0: projects.length })}
                      <ChevronRight size={16} aria-hidden="true" />
                    </strong>
                  </Link>
                ))}
            </div>
          </section>
        </div>
      )}
      {tab === "design" && (
        <ConnectedProgramThemes
          api={api}
          program={program}
          catalog={catalog}
          blocked={head.loading || !!head.error}
          accept={accept}
        />
      )}
      {tab === "cuesheets" && (
        <section className="panel program-related">
          <div className="section-heading">
            <div>
              <h2>{tr("프로그램 큐시트")}</h2>
              <DetailHint label={tr("큐시트 안내")}>
                {tr("회차별 내용과 적용된 디자인 테마를 확인합니다.")}
              </DetailHint>
            </div>
            {link("cuesheets", "큐시트 목록")}
          </div>
          {!cues.length && <p>{tr("등록된 큐시트가 없습니다.")}</p>}
          {cues.map((cue) => (
            <article className="program-cue" key={cue.id}>
              <div>
                <Link
                  className="quiet-link"
                  to={`/cuesheets/${encodeURIComponent(cue.id)}/`}
                  search={{ workspace: api.workspace }}
                >
                  <strong>{cue.title}</strong>
                  <ArrowUpRight size={14} />
                </Link>
                <p>
                  {members.find((m) => m.actorId === cue.assigneeActorId)
                    ?.label ??
                    cue.assigneeActorId ??
                    tr("미지정")}{" "}
                  · {cue.airDate ?? tr("일정 미등록")}
                  {cue.airTime ? ` ${cue.airTime}` : ""}
                </p>
                <Status>
                  {tr("그래픽 {{value0}}개", { value0: cue.itemCount })}
                </Status>
              </div>
              <ProgramCueTheme
                api={api}
                cue={cue}
                catalog={catalog}
                programId={program.id}
              />
            </article>
          ))}
        </section>
      )}
      {tab === "playout" && (
        <ProgramProjects
          api={api}
          projects={projects}
          list={link("playout", "송출 프로젝트 목록")}
        />
      )}
      {editing && api.allowed("draft.edit") && (
        <ProgramForm
          api={api}
          initial={program}
          members={members}
          others={data.programs}
          close={() => setEditing(false)}
          restoreFocus={() =>
            editOpener.current?.focus({ preventScroll: true })
          }
          saved={(record) => {
            accept({ program: record });
            setEditing(false);
          }}
        />
      )}
    </div>
  );
}
function ProgramProjects({
  api,
  projects,
  list,
}: {
  api: GraphicApi;
  projects: PlayoutSummary[];
  list: React.ReactNode;
}) {
  useLocale();
  const one = usePgmWatch(api, null, true, "1TV"),
    two = usePgmWatch(api, null, true, "2TV");
  return (
    <section className="panel program-related">
      <div className="section-heading">
        <div>
          <h2>{tr("송출 프로젝트")}</h2>
          <DetailHint label={tr("송출 상태 안내")}>
            {tr("프로젝트의 제작 상태와 렌더러의 출력 확인을 구분합니다.")}
          </DetailHint>
        </div>
        {list}
      </div>
      <div className="program-playout-grid">
        {projects.map((project) => {
          const watch = project.outlet === "1TV" ? one : two,
            target = watch.summaries.find(
              (t) => t.summary.project.id === project.id,
            );
          return (
            <article key={project.id} className="program-playout-card">
              {target ? (
                <ProjectMonitor
                  api={api}
                  target={target}
                  nowMs={watch.nowMs}
                  paused={watch.paused}
                />
              ) : (
                <MonitorViewport>
                  <div className="playout-pgm-empty">
                    {tr("확인된 출력 자료 없음")}
                  </div>
                </MonitorViewport>
              )}
              <div>
                <Status>
                  {project.status === "preparing"
                    ? tr("준비 중")
                    : project.status}
                </Status>
                <Link
                  to={`/playout/${encodeURIComponent(project.id)}/`}
                  search={{ workspace: api.workspace }}
                >
                  <strong>{project.title}</strong>
                </Link>
                <span>
                  <Radio size={14} />
                  {project.outlet} · {project.airDate ?? tr("일정 미등록")}
                </span>
              </div>
            </article>
          );
        })}
      </div>
      {!projects.length && <p>{tr("등록된 송출 프로젝트가 없습니다.")}</p>}
    </section>
  );
}
function ProjectMonitor({
  api,
  target,
  nowMs,
  paused,
}: {
  api: GraphicApi;
  target: TimedPgmSummary;
  nowMs: number;
  paused: boolean;
}) {
  useLocale();
  const pgm = useHomePgmFrame(api, target, nowMs, paused);
  return (
    <ProgramMonitor
      api={api}
      frame={pgm.frame}
      confirmed={pgm.confirmed}
      message={pgm.message}
      composite={false}
      retryVersion={0}
    />
  );
}
