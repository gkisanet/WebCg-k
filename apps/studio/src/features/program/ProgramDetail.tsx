import { Link, useLocation, useParams } from "@tanstack/react-router";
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
} from "lucide-react";
import { useRef, useState } from "react";
import { BasicInfoDialog } from "../../components/BasicInfoDialog";
import { canEditBasicInfo } from "../../components/basic-info";
import { projectScheduleLabel } from "../../components/broadcast-date";
import { Empty, GraphicPreview, Status } from "../../components/ui";
import { Button } from "../../components/ui/button";
import { tr, useLocale } from "../../i18n";
import { allowed, pageById } from "../../model";
import { Missing } from "../../shell/Pages";
import { useMock } from "../../state";
import { CueTheme } from "../cuesheet/CueTheme";
import { ProgramDetailHeading } from "./ProgramDetailHeading";
import { ProgramThemes } from "./ProgramThemes";
import { programPath, themeLabel, usePrograms } from "./program-data";

const tabs = [
  { id: "overview", name: "개요", icon: LayoutDashboard },
  { id: "cuesheets", name: "큐시트", icon: ListChecks },
  { id: "design", name: "디자인 테마", icon: Palette },
  { id: "playout", name: "송출", icon: Radio },
];

export function ProgramDetail() {
  useLocale();
  const { programId } = useParams({ strict: false });
  const { data } = usePrograms();
  const { person, workspace } = useMock();
  const [editing, setEditing] = useState(false);
  const editOpener = useRef<HTMLButtonElement | null>(null);
  const search = useLocation({ select: (l) => l.searchStr });
  const fromDashboard = new URLSearchParams(search).get("fromDashboard");
  if (!allowed(pageById("programs"), person)) return <Missing denied />;
  const program = data.programs.find((p) => p.id === programId);
  if (!program) return <Missing />;
  const visibleTabs = tabs.filter(
    (t) => t.id !== "playout" || allowed(pageById("playout"), person),
  );
  const requested = new URLSearchParams(search).get("tab");
  const preferred = person.roles.includes("design")
    ? "design"
    : person.roles.includes("editorial")
      ? "cuesheets"
      : person.roles.includes("playout")
        ? "playout"
        : "overview";
  const tab =
    visibleTabs.find((t) => t.id === (requested ?? preferred))?.id ??
    "overview";
  const cues = data.cues.filter(
    (c) => !c.archivedAt && c.programId === program.id,
  );
  const projects = data.projects.filter(
    (p) => !p.archivedAt && p.programId === program.id,
  );
  const nextProject =
    projects.find((p) => p.status !== "송출 중") ?? projects[0];
  const returnProject = allowed(pageById("playout"), person)
    ? data.projects.find(
        (p) => p.id === new URLSearchParams(search).get("fromProject"),
      )
    : undefined;
  const themes = data.themes.filter((t) => t.programId === program.id);
  const linked = (id: string, label: string) => (
    <Button variant="quiet" asChild>
      <Link to={pageById(id).path} search={{ program: program.id }}>
        {label}
        <ArrowUpRight size={14} />
      </Link>
    </Button>
  );
  return (
    <div className="page program-detail">
      <div className="program-return-links">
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
        <Link className="quiet-link" to="/programs/">
          <ArrowLeft size={14} />
          {tr("프로그램 목록")}
        </Link>
      </div>
      <ProgramDetailHeading
        title={program.title}
        workspace={workspace.name}
        assignee={program.owner}
        actions={
          <>
            <Status>{program.status}</Status>
            {canEditBasicInfo("programs", person) && (
              <Button
                ref={editOpener}
                variant="quiet"
                className="ui-tonal-action"
                onClick={() => setEditing(true)}
              >
                <Pencil size={14} aria-hidden="true" />
                {tr("기본 정보 수정")}
              </Button>
            )}
          </>
        }
      />
      <nav className="program-tabs" aria-label={tr("프로그램 상세 메뉴")}>
        {visibleTabs.map((t) => (
          <Link
            key={t.id}
            to={programPath(program.id)}
            search={{
              tab: t.id,
              ...(returnProject ? { fromProject: returnProject.id } : {}),
              ...(fromDashboard ? { fromDashboard } : {}),
            }}
            aria-current={tab === t.id ? "page" : undefined}
          >
            <t.icon size={16} aria-hidden="true" />
            {tr(t.name)}
            {t.id === "cuesheets" && <span>{cues.length}</span>}
            {t.id === "design" && <span>{themes.length}</span>}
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
                {cues.some((c) => c.status === "준비 완료")
                  ? tr("방송 준비 완료")
                  : tr("제작 진행 중")}
              </Status>
            </div>
            <dl>
              <div>
                <dt>
                  <CalendarDays size={15} aria-hidden="true" />
                  {tr("다음 방송")}
                </dt>
                <dd>
                  {nextProject
                    ? projectScheduleLabel(nextProject)
                    : tr("일정 미등록")}
                </dd>
              </div>
              <div>
                <dt>
                  <Palette size={15} aria-hidden="true" />
                  {tr("그래픽 원본 기본 테마")}
                </dt>
                <dd>{themeLabel(data, program.defaultTheme)}</dd>
              </div>
            </dl>
          </section>
          <section className="panel program-summary">
            <h2>{tr("제작 준비")}</h2>
            <div className="program-progress">
              <Link to={programPath(program.id)} search={{ tab: "cuesheets" }}>
                <span>
                  <ListChecks size={16} aria-hidden="true" />
                  {tr("큐시트 · 내용 준비")}
                </span>
                <strong>
                  {cues.length}
                  {tr("건")}
                  <ChevronRight size={16} aria-hidden="true" />
                </strong>
              </Link>
              <Link to={programPath(program.id)} search={{ tab: "design" }}>
                <span>
                  <Palette size={16} aria-hidden="true" />
                  {tr("디자인 테마 · 게시 준비")}
                </span>
                <strong>
                  {themes.filter((t) => t.publications.length).length}
                  {tr("개 게시")}
                  <ChevronRight size={16} aria-hidden="true" />
                </strong>
              </Link>
              {allowed(pageById("playout"), person) && (
                <Link to={programPath(program.id)} search={{ tab: "playout" }}>
                  <span>
                    <Radio size={16} aria-hidden="true" />
                    {tr("송출 프로젝트")}
                  </span>
                  <strong>
                    {projects.length}
                    {tr("개")}
                    <ChevronRight size={16} aria-hidden="true" />
                  </strong>
                </Link>
              )}
            </div>
          </section>
        </div>
      )}
      {tab === "cuesheets" && (
        <section className="panel program-related">
          <div className="section-heading">
            <div>
              <h2>{tr("프로그램 큐시트")}</h2>
            </div>
            {linked("cuesheets", "큐시트 목록")}
          </div>
          {!cues.length && <Empty />}
          {cues.map((cue) => (
            <article className="program-cue" key={cue.id}>
              <div>
                <Link
                  className="quiet-link"
                  to="/cuesheets/"
                  search={{ program: program.id, item: cue.id }}
                >
                  <strong>{cue.title}</strong>
                  <ArrowUpRight size={14} />
                </Link>
                <p>
                  {cue.owner} · {cue.date}
                </p>
                <Status>{cue.status}</Status>
              </div>
              <CueTheme cue={cue} />
            </article>
          ))}
        </section>
      )}
      {tab === "design" && (
        <ProgramThemes
          key={`${workspace.id}:${person.id}:${program.id}`}
          program={program}
        />
      )}
      {tab === "playout" && (
        <section className="panel program-related">
          <div className="section-heading">
            <div>
              <h2>{tr("송출 프로젝트")}</h2>
            </div>
            {linked("playout", "송출 프로젝트 목록")}
          </div>
          <div className="program-playout-grid">
            {projects.map((project) => (
              <Link
                key={project.id}
                className="program-playout-card"
                to="/playout/"
                search={{ program: program.id, project: project.id }}
              >
                <GraphicPreview
                  title={project.program}
                  variant={project.variant}
                />
                <div>
                  <Status>{project.status}</Status>
                  <strong>{project.title}</strong>
                  <span>
                    <Radio size={14} />
                    {project.outlet} · {projectScheduleLabel(project)}
                  </span>
                </div>
              </Link>
            ))}
          </div>
          {!projects.length && <Empty />}
        </section>
      )}
      {editing && canEditBasicInfo("programs", person) && (
        <BasicInfoDialog
          page="programs"
          id={program.id}
          onClose={() => setEditing(false)}
          onRestoreFocus={() =>
            editOpener.current?.focus({ preventScroll: true })
          }
          onSaved={() => {}}
        />
      )}
      <p className="program-session-note">
        {tr("목업 · 변경은 현재 세션에만 저장")}
      </p>
    </div>
  );
}
