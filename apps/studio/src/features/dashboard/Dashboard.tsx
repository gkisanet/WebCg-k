import { Link, useLocation } from "@tanstack/react-router";
import { ArrowUpRight, CalendarDays, ChevronRight, Inbox } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { BroadcastCards } from "../../components/BroadcastCards";
import {
  HomeWorkContent,
  HomeWorkFilters,
  useHomeWorkFilter,
} from "../../components/HomeWork";
import { PageLink, SectionTitle, Status } from "../../components/ui";
import { tr, useLocale } from "../../i18n";
import { allowed, pageById, roleHomes } from "../../model";
import { useMock } from "../../state";
import { useCommunication } from "../communication/communication";
import {
  personName,
  taskNeedsReview,
} from "../communication/communication-model";
import { useCueReadiness } from "../cuesheet/cue-readiness";
import { usePrograms } from "../program/program-data";
import {
  dashboardDate,
  dashboardItems,
  type HomeItem,
  homeDestination,
} from "./dashboard-data";

function WorkLink({
  entry,
  compact = false,
  status,
}: {
  entry: HomeItem;
  compact?: boolean;
  status?: string;
}) {
  useLocale();
  const Icon = pageById(entry.page).icon;
  return (
    <Link
      {...homeDestination(entry)}
      className={`home-work-item ${compact ? "compact" : "home-work-row"}`}
      data-home-key={entry.key}
      data-home-cue={entry.cueId}
    >
      {compact ? (
        <>
          <span className="home-work-icon">
            <Icon size={18} />
          </span>
          <div className="home-work-copy">
            <div className="home-work-context">
              <span>{tr(entry.kind)}</span>
              {entry.item.program &&
                !entry.item.title.includes(entry.item.program) && (
                  <span>{entry.item.program}</span>
                )}
            </div>
            <strong>{entry.item.title}</strong>
            {entry.when && <small>{entry.when}</small>}
            {entry.note && <p>{entry.note}</p>}
          </div>
          <Status>{status ?? entry.status}</Status>
          <ChevronRight size={16} className="home-work-arrow" />
        </>
      ) : (
        <HomeWorkContent
          icon={Icon}
          kind={entry.kind}
          title={entry.item.title}
          program={entry.item.program}
          requester={entry.requester}
          when={entry.when}
          note={entry.note}
          status={<Status>{status ?? entry.status}</Status>}
        />
      )}
    </Link>
  );
}

export function Dashboard() {
  useLocale();
  const { person, workspace } = useMock();
  const [filter, setFilter] = useHomeWorkFilter(
    JSON.stringify(["reference", workspace.id, person.id]),
  );
  const { data } = usePrograms();
  const comm = useCommunication();
  const preparation = useCueReadiness(data.cues);
  const role = person.roles[0] ?? "production";
  const home = roleHomes[role];
  const [live, setLive] = useState(true);
  const root = useRef<HTMLDivElement>(null);
  const search = useLocation({ select: (location) => location.searchStr });
  const returning = new URLSearchParams(search).get("item");
  useEffect(() => {
    if (!returning) return;
    const link = root.current?.querySelector<HTMLElement>(
      `[data-home-key="${CSS.escape(returning)}"]`,
    );
    (link ?? root.current?.querySelector<HTMLElement>("h1"))?.focus();
  }, [returning]);
  const model = dashboardItems(data, person, workspace.id);
  const lists = [...new Set(model.allWork.map((entry) => entry.page))];
  if (!lists.length) lists.push(home.primary);
  const notices = [
    ...comm.state.announcements
      .slice()
      .sort(
        (a, b) =>
          Number(b.pinned) - Number(a.pinned) ||
          b.createdAt.localeCompare(a.createdAt),
      )
      .slice(0, 2)
      .map((a) => ({
        id: a.id,
        title: a.title,
        status: a.pinned ? "고정 공지" : "공지",
      })),
    ...comm.events
      .filter((e) => e.kind === "notice")
      .slice(-1)
      .map((e) => ({ id: e.id, title: e.title, status: "팀 안내" })),
  ];
  const actionTasks = comm.mine;
  const workItems = model.allWork.filter(
    (e) => !actionTasks.some((t) => t.cueId === e.cueId),
  );
  const kinds = [
    ...actionTasks.map(() => "디자인 요청"),
    ...workItems.map((entry) => entry.kind),
  ];
  const activeFilter = kinds.includes(filter) ? filter : "all";
  const visibleTasks = actionTasks
    .filter(() => activeFilter === "all" || activeFilter === "디자인 요청")
    .slice(0, 6);
  const visibleWork = workItems
    .filter((entry) => activeFilter === "all" || activeFilter === entry.kind)
    .slice(0, 6 - visibleTasks.length);
  const filteredCount =
    activeFilter === "all"
      ? kinds.length
      : kinds.filter((kind) => kind === activeFilter).length;
  const scheduleItems = model.schedule.filter(
    (entry) =>
      !visibleWork.some(
        (work) =>
          work.key === entry.key ||
          (work.page === "cuesheets" && work.cueId === entry.cueId),
      ) && !visibleTasks.some((task) => task.cueId === entry.cueId),
  );
  return (
    <div className="page dashboard" ref={root}>
      <div className="page-heading">
        <div>
          <h1 tabIndex={-1}>{home.title}</h1>
          <p>
            {tr("{{value0}}님, {{value1}}", {
              value0: person.name,
              value1: tr(home.sub),
            })}
          </p>
        </div>
        <span className="home-example-date">
          <CalendarDays size={15} />
          {dashboardDate}
          {tr(" · 예시 날짜")}
        </span>
      </div>
      {allowed(pageById("playout"), person) && (
        <BroadcastCards
          projects={data.projects}
          showLive={live}
          onToggle={() => setLive((value) => !value)}
        />
      )}
      <div className="dashboard-grid">
        <section className="panel home-work-panel" aria-label={tr(model.title)}>
          <SectionTitle title={tr(model.title)} />
          <HomeWorkFilters
            kinds={kinds}
            value={activeFilter}
            onChange={setFilter}
          />
          {person.roles.includes("design") && (
            <p className="home-section-note">
              {tr("내 담당 항목과 팀에 들어온 디자인 요청")}
            </p>
          )}
          {workItems.length || actionTasks.length ? (
            <div className="home-work-list">
              {visibleTasks.map((task) => (
                <Link
                  key={task.id}
                  to="/communication/"
                  search={{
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
                      data.cues.find((cue) => cue.id === task.cueId)?.program
                    }
                    requester={personName(task.authorId)}
                    when={
                      task.due
                        ? `마감 ${task.due.replace("T", " · ")}`
                        : "일정 미정"
                    }
                    note={task.body}
                    status={
                      <Status>
                        {data.cues.some(
                          (cue) =>
                            cue.id === task.cueId && taskNeedsReview(cue, task),
                        )
                          ? tr("재확인 필요")
                          : task.status}
                      </Status>
                    }
                  />
                </Link>
              ))}
              {visibleWork.map((entry) => (
                <WorkLink
                  key={entry.key}
                  entry={entry}
                  status={
                    entry.page === "cuesheets"
                      ? preparation.get(entry.item.id)?.status
                      : undefined
                  }
                />
              ))}
            </div>
          ) : (
            <div className="home-empty">
              <Inbox size={25} />
              <strong>
                {model.title === "내 작업"
                  ? tr("현재 맡은 작업이 없습니다")
                  : tr("확인할 항목이 없습니다")}
              </strong>
              <p>{tr("담당 항목과 진행 상황이 여기에 표시됩니다.")}</p>
            </div>
          )}
          <div className="home-work-footer">
            {filteredCount > 6 && (
              <span>
                {tr("{{value0}}개 표시 · 전체{{value1}}{{value2}}개", {
                  value0: visibleTasks.length + visibleWork.length,
                  value1: " ",
                  value2: filteredCount,
                })}
              </span>
            )}
            <div>
              {!!actionTasks.length && (
                <Link
                  to="/communication/"
                  search={{ tab: "tasks" }}
                  className="quiet-link"
                >
                  {tr("내 할 일 모두 보기")}
                </Link>
              )}
              {lists.map((id) => (
                <PageLink key={id} id={id} className="quiet-link">
                  {pageById(id).title}
                  {tr(" 목록 ")}
                  <ArrowUpRight size={13} />
                </PageLink>
              ))}
            </div>
          </div>
        </section>
        <aside className="dashboard-aside">
          <section
            className="panel home-schedule-panel"
            aria-label={tr("방송 예정")}
          >
            <SectionTitle title={tr("방송 예정")} />
            {scheduleItems.length ? (
              <div className="home-schedule-list">
                {scheduleItems.map((entry) => (
                  <WorkLink key={entry.key} entry={entry} compact />
                ))}
              </div>
            ) : (
              <p className="home-side-empty">
                {tr("추가로 표시할 방송 일정이 없습니다.")}
              </p>
            )}
          </section>
          <section className="panel notice-panel" aria-label={tr("팀 알림")}>
            <SectionTitle title={tr("팀 알림")} id="communication" />
            {notices.length ? (
              notices.map((item) => (
                <Link
                  key={item.id}
                  to="/communication/"
                  search={{
                    item: item.id,
                    tab: "news",
                    fromDashboard: `communication:${item.id}`,
                  }}
                  className="notice-item"
                  data-home-key={`communication:${item.id}`}
                >
                  <div>
                    <strong>{item.title}</strong>
                    <small>{item.status}</small>
                  </div>
                  {comm.events.some(
                    (e) => e.targetId === item.id && !comm.read.includes(e.id),
                  ) && (
                    <span
                      className="unread-dot"
                      role="img"
                      aria-label={tr("안 읽음")}
                    />
                  )}
                </Link>
              ))
            ) : (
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
